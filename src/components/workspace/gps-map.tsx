"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

const MAP_WIDTH = 280;
const MAP_HEIGHT = 140;

type Coordinate = readonly [longitude: number, latitude: number];
type City = readonly [
	name: string,
	latitude: number,
	longitude: number,
	countryCode: string,
];

type MapData = {
	landPath: string;
	city: City;
};

type LoadState =
	| { status: "loading" }
	| { status: "ready"; data: MapData }
	| { status: "error"; message: string };

let landPathPromise: Promise<string> | undefined;
let citiesPromise: Promise<City[]> | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCoordinate(value: unknown): Coordinate {
	if (
		!Array.isArray(value) ||
		value.length < 2 ||
		typeof value[0] !== "number" ||
		typeof value[1] !== "number" ||
		!Number.isFinite(value[0]) ||
		!Number.isFinite(value[1])
	) {
		throw new Error("Natural Earth contains an invalid coordinate");
	}
	return [value[0], value[1]];
}

function parseRing(value: unknown): Coordinate[] {
	if (!Array.isArray(value)) {
		throw new Error("Natural Earth contains an invalid polygon ring");
	}
	return value.map(parseCoordinate);
}

function parsePolygon(value: unknown): Coordinate[][] {
	if (!Array.isArray(value)) {
		throw new Error("Natural Earth contains an invalid polygon");
	}
	return value.map(parseRing);
}

function parseLandPolygons(value: unknown): Coordinate[][][] {
	if (!isRecord(value) || !Array.isArray(value.features)) {
		throw new Error("Natural Earth data is not a GeoJSON feature collection");
	}

	const polygons: Coordinate[][][] = [];
	for (const feature of value.features) {
		if (!isRecord(feature) || !isRecord(feature.geometry)) {
			throw new Error("Natural Earth contains an invalid feature");
		}
		const { type, coordinates } = feature.geometry;
		if (type === "Polygon") {
			polygons.push(parsePolygon(coordinates));
		} else if (type === "MultiPolygon") {
			if (!Array.isArray(coordinates)) {
				throw new Error("Natural Earth contains an invalid multipolygon");
			}
			for (const polygon of coordinates) {
				polygons.push(parsePolygon(polygon));
			}
		} else {
			throw new Error(
				`Natural Earth contains unsupported geometry: ${String(type)}`,
			);
		}
	}
	return polygons;
}

function parseCities(value: unknown): City[] {
	if (!Array.isArray(value)) {
		throw new Error("GeoNames data is not an array");
	}
	return value.map((row) => {
		if (
			!Array.isArray(row) ||
			row.length !== 4 ||
			typeof row[0] !== "string" ||
			typeof row[1] !== "number" ||
			typeof row[2] !== "number" ||
			typeof row[3] !== "string" ||
			!Number.isFinite(row[1]) ||
			!Number.isFinite(row[2]) ||
			!/^[A-Z]{2}$/.test(row[3])
		) {
			throw new Error("GeoNames contains an invalid city record");
		}
		return [row[0], row[1], row[2], row[3]];
	});
}

function project(latitude: number, longitude: number): Coordinate {
	return [
		((longitude + 180) / 360) * MAP_WIDTH,
		((90 - latitude) / 180) * MAP_HEIGHT,
	];
}

function buildLandPath(polygons: Coordinate[][][]): string {
	return polygons
		.flatMap((polygon) =>
			polygon.map((ring) =>
				ring
					.map(([longitude, latitude], index) => {
						const [x, y] = project(latitude, longitude);
						return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
					})
					.join(" ")
					.concat(" Z"),
			),
		)
		.join(" ");
}

async function fetchJson(path: string): Promise<unknown> {
	const response = await fetch(path);
	if (!response.ok) {
		throw new Error(`Could not load ${path}: HTTP ${response.status}`);
	}
	return response.json();
}

function loadLandPath(): Promise<string> {
	landPathPromise ??= fetchJson("/geo/land.json").then((value) =>
		buildLandPath(parseLandPolygons(value)),
	);
	return landPathPromise;
}

function loadCities(): Promise<City[]> {
	citiesPromise ??= fetchJson("/geo/cities.json").then(parseCities);
	return citiesPromise;
}

function nearestCity(
	cities: City[],
	latitude: number,
	longitude: number,
): City {
	if (cities.length === 0) {
		throw new Error("GeoNames contains no cities");
	}
	let nearest = cities[0];
	let nearestDistance = Number.POSITIVE_INFINITY;
	for (const city of cities) {
		const latitudeDelta = city[1] - latitude;
		const longitudeDelta = city[2] - longitude;
		const distance = latitudeDelta ** 2 + longitudeDelta ** 2;
		if (distance < nearestDistance) {
			nearest = city;
			nearestDistance = distance;
		}
	}
	return nearest;
}

function countryName(countryCode: string, locale: string): string {
	return (
		new Intl.DisplayNames([locale], { type: "region" }).of(countryCode) ??
		countryCode
	);
}

export function formatGpsCoordinates(
	latitude: number,
	longitude: number,
): string {
	const latitudeDirection = latitude < 0 ? "S" : "N";
	const longitudeDirection = longitude < 0 ? "W" : "E";
	return `${Math.abs(latitude).toFixed(4)}° ${latitudeDirection}, ${Math.abs(longitude).toFixed(4)}° ${longitudeDirection}`;
}

export function GpsMap({
	latitude,
	longitude,
}: {
	latitude: number;
	longitude: number;
}) {
	const t = useTranslations("Map");
	const locale = useLocale();
	const [state, setState] = useState<LoadState>({ status: "loading" });

	useEffect(() => {
		let active = true;
		setState({ status: "loading" });
		void Promise.all([loadLandPath(), loadCities()])
			.then(([landPath, cities]) => {
				if (active) {
					setState({
						status: "ready",
						data: { landPath, city: nearestCity(cities, latitude, longitude) },
					});
				}
			})
			.catch(() => {
				if (active) {
					setState({ status: "error", message: t("loadError") });
				}
			});
		return () => {
			active = false;
		};
	}, [latitude, longitude, t]);

	if (state.status === "loading") {
		return (
			<p className="mt-3 font-mono text-[10px] text-faint" role="status">
				{t("loading")}
			</p>
		);
	}
	if (state.status === "error") {
		return (
			<p className="mt-3 text-xs leading-5 text-danger" role="alert">
				{t("unavailable", { message: state.message })}
			</p>
		);
	}

	const [pinX, pinY] = project(latitude, longitude);
	const [cityName, , , countryCode] = state.data.city;
	const location = t("near", {
		city: cityName,
		country: countryName(countryCode, locale),
	});
	const coordinates = formatGpsCoordinates(latitude, longitude);

	return (
		<figure className="mt-3 w-full max-w-[280px]" data-gps-context="true">
			<svg
				aria-label={t("aria", { coordinates, location })}
				className="block h-auto w-full overflow-hidden rounded-compact border border-line-strong bg-surface-2"
				data-gps-map="true"
				height={MAP_HEIGHT}
				role="img"
				viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
				width={MAP_WIDTH}
			>
				<path
					d={state.data.landPath}
					className="fill-surface-3 stroke-line-strong"
					fillRule="evenodd"
					strokeWidth="0.45"
					vectorEffect="non-scaling-stroke"
				/>
				<g className="stroke-accent" strokeWidth="1.5">
					<line x1={pinX - 6} x2={pinX + 6} y1={pinY} y2={pinY} />
					<line x1={pinX} x2={pinX} y1={pinY - 6} y2={pinY + 6} />
				</g>
				<circle
					cx={pinX}
					cy={pinY}
					fill="var(--surface-2)"
					r={4}
					stroke="var(--accent)"
					strokeWidth={2}
				/>
				<circle cx={pinX} cy={pinY} fill="var(--accent)" r={1.5} />
			</svg>
			<figcaption>
				<p className="mt-2 text-xs font-medium text-text">{location}</p>
				<p className="mt-1 font-mono text-[9px] leading-4 text-faint">
					{t("attribution")}
				</p>
			</figcaption>
		</figure>
	);
}
