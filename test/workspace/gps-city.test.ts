import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	type City,
	nearestCity,
	parseCities,
} from "../../src/lib/workspace/gps";

function shippedCities(): City[] {
	const url = new URL("../../public/geo/cities.json", import.meta.url);
	const raw: unknown = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
	return parseCities(raw);
}

describe("nearestCity", () => {
	it("picks the geodesically nearest shipped city at mid-latitudes", () => {
		expect(nearestCity(shippedCities(), 50.0, 3.0)[0]).toBe("Amiens");
	});

	it("scales longitude distance by latitude", () => {
		const cities: City[] = [
			["North", 81, 12, "XX"],
			["East", 80, 14, "XX"],
		];
		expect(nearestCity(cities, 80, 12)[0]).toBe("East");
	});

	it("stays sane at the equator", () => {
		const cities: City[] = [
			["Quito", -0.18, -78.47, "EC"],
			["Libreville", 0.39, 9.45, "GA"],
			["Nairobi", -1.29, 36.82, "KE"],
		];
		expect(nearestCity(cities, 0, 9.5)[0]).toBe("Libreville");
	});

	it("handles the poles without longitude blowup", () => {
		const cities: City[] = [
			["Polar", 89.99, 170, "XX"],
			["Equator", 0, 0, "YY"],
		];
		expect(nearestCity(cities, 90, 0)[0]).toBe("Polar");
		const poleCandidates: City[] = [
			["AtPole", 90, 0, "XX"],
			["AlmostPole", 89.5, 180, "YY"],
		];
		expect(nearestCity(poleCandidates, 90, 100)[0]).toBe("AtPole");
	});

	it("rejects empty city data", () => {
		expect(() => nearestCity([], 0, 0)).toThrow("GeoNames contains no cities");
	});
});
