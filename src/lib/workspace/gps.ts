export type City = readonly [
	name: string,
	latitude: number,
	longitude: number,
	countryCode: string,
];

const EARTH_RADIUS_KM = 6371.0088;

function toRadians(degrees: number): number {
	return degrees * (Math.PI / 180);
}

export function haversineDistanceKm(
	latitudeA: number,
	longitudeA: number,
	latitudeB: number,
	longitudeB: number,
): number {
	const latitudeDelta = toRadians(latitudeB - latitudeA);
	const longitudeDelta = toRadians(longitudeB - longitudeA);
	const a =
		Math.sin(latitudeDelta / 2) ** 2 +
		Math.cos(toRadians(latitudeA)) *
			Math.cos(toRadians(latitudeB)) *
			Math.sin(longitudeDelta / 2) ** 2;
	return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function parseCities(value: unknown): City[] {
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

export function nearestCity(
	cities: readonly City[],
	latitude: number,
	longitude: number,
): City {
	const first = cities[0];
	if (!first) {
		throw new Error("GeoNames contains no cities");
	}
	let nearest = first;
	let nearestDistance = Number.POSITIVE_INFINITY;
	for (const city of cities) {
		const distance = haversineDistanceKm(latitude, longitude, city[1], city[2]);
		if (distance < nearestDistance) {
			nearest = city;
			nearestDistance = distance;
		}
	}
	return nearest;
}

/**
 * Cache a loader's fulfilled promise, but clear it on rejection so a later
 * mount or coordinate change can retry after a transient fetch failure.
 */
export function createCachedLoader<T>(
	load: () => Promise<T>,
): () => Promise<T> {
	let cached: Promise<T> | undefined;
	return () => {
		if (!cached) {
			const request = (async () => load())();
			cached = request;
			void request.catch(() => {
				if (cached === request) {
					cached = undefined;
				}
			});
		}
		return cached;
	};
}
