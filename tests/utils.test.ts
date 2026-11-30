import { describe, expect, it } from "vitest";
import { isExemptPackage } from "../src/utils.js";

describe("isExemptPackage", () => {
    it("should follow WordPress's list of bundled packages", () => {
        expect(isExemptPackage("@wordpress/icons")).toBe(true);
        expect(isExemptPackage("@wordpress/dataviews")).toBe(true);
        expect(isExemptPackage("@wordpress/grid")).toBe(true);
        expect(isExemptPackage("@wordpress/image-editor")).toBe(true);
    });

    it("should exempt subpaths of bundled packages", () => {
        expect(isExemptPackage("@wordpress/dataviews/wp")).toBe(true);
        expect(isExemptPackage("@wordpress/dataviews/build-style/style.css")).toBe(true);
        expect(isExemptPackage("@wordpress/components/build-style/style.css")).toBe(false);
    });

    it("should not exempt WordPress scripts or other packages", () => {
        expect(isExemptPackage("@wordpress/element")).toBe(false);
        expect(isExemptPackage("@wordpress/block-editor")).toBe(false);
        expect(isExemptPackage("react")).toBe(false);
    });
});
