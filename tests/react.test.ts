import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { wordpressReact } from "../src/externals/react.js";

describe("wordpressReact", () => {
    let root: string;
    let importer: string;
    let reactFile: string;

    // Stands in for the bundler's resolver; `missing` isn't installed.
    const context = {
        resolve: async (source: string) =>
            source === "missing"
                ? null
                : { id: path.join(root, "node_modules", source, "index.js") },
    };

    const evaluate = (code: string, window?: object) => {
        const module = { exports: {} as unknown };
        const require = () => ({ bundled: true });
        new Function("module", "require", "window", code)(module, require, window);
        return module.exports;
    };

    beforeAll(() => {
        // A stand-in for the project's installed React.
        root = fs.mkdtempSync(path.join(os.tmpdir(), "wordpress-react-"));
        importer = path.join(root, "src", "app.js");
        reactFile = path.join(root, "node_modules", "react", "index.js");

        fs.mkdirSync(path.dirname(reactFile), { recursive: true });
        fs.writeFileSync(
            path.join(root, "node_modules", "react", "package.json"),
            '{"name":"react"}',
        );
        fs.writeFileSync(
            reactFile,
            "module.exports = { useState() {}, createElement() {}, version: '19.0.0' };",
        );
    });

    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    it("should resolve React imports and track WordPress's React scripts", async () => {
        let used = 0;
        const plugin = wordpressReact(
            () => root,
            () => used++,
        );

        expect(await plugin.resolveId.call(context, "react", importer)).toBe(
            `\0wordpress-react:react|${reactFile}`,
        );
        expect(await plugin.resolveId.call(context, "react/jsx-runtime")).toBe(
            `\0wordpress-react:react/jsx-runtime|${path.join(root, "node_modules", "react/jsx-runtime", "index.js")}`,
        );
        expect(used).toBe(2);
    });

    it("should leave externalized React and Vite's dependency scan alone", async () => {
        const plugin = wordpressReact(
            () => root,
            () => {},
        );
        const external = { resolve: async () => ({ id: "react", external: true }) };

        expect(await plugin.resolveId.call(external, "react", importer)).toBeNull();
        expect(await plugin.resolveId.call(context, "react", importer, { scan: true })).toBeNull();
    });

    it("should leave React's own imports and other packages alone", async () => {
        const plugin = wordpressReact(
            () => root,
            () => {},
        );
        const reactDom = path.join(root, "node_modules", "react-dom", "cjs", "react-dom.js");

        expect(await plugin.resolveId.call(context, "react", reactDom)).toBeNull();
        expect(await plugin.resolveId.call(context, "lodash", importer)).toBeNull();
    });

    it("should use WordPress's React when it's on the page and the bundled copy otherwise", async () => {
        const plugin = wordpressReact(
            () => root,
            () => {},
        );
        const code = plugin.load(
            (await plugin.resolveId.call(context, "react", importer)) as string,
        ) as string;
        const wordpressReact18 = { version: "18.3.1" };

        expect(code).toContain(`require(${JSON.stringify(reactFile)})`);
        expect(evaluate(code, { React: wordpressReact18, ReactDOM: {}, ReactJSXRuntime: {} })).toBe(
            wordpressReact18,
        );
        expect(evaluate(code, {})).toEqual({ bundled: true });
        expect(evaluate(code)).toEqual({ bundled: true });
    });

    it("should only use WordPress's React when React isn't installed", async () => {
        const plugin = wordpressReact(
            () => root,
            () => {},
        );
        const missingReact = {
            resolve: async () => null,
        };
        const code = plugin.load(
            (await plugin.resolveId.call(missingReact, "react", importer)) as string,
        ) as string;

        expect(code).not.toContain("require(");
        expect(code).toContain("window.React");
    });

    it("should export named bindings for source served by the dev server", async () => {
        const plugin = wordpressReact(
            () => root,
            () => {},
        );
        const virtualImporter = "\0virtual:component";
        const code = plugin.loadModule(
            (await plugin.resolveId.call(context, "react", virtualImporter)) as string,
        );

        expect(code).toContain(`import * as bundled from ${JSON.stringify(reactFile)};`);
        expect(code).toContain("export const { useState, createElement, version } = mod;");
    });
});
