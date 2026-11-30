/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, beforeEach, vi } from "vitest";
import type { Plugin, TransformResult } from "vite";

// Mock WordPress dependency extraction plugin before importing our plugin
vi.mock("@wordpress/dependency-extraction-webpack-plugin/lib/util", () => ({
    defaultRequestToExternal: vi.fn((request: string) => {
        // Like the real helper, bundled packages aren't externals.
        if (["@wordpress/icons", "@wordpress/dataviews"].includes(request)) {
            return undefined;
        }

        if (request.startsWith("@wordpress/")) {
            const pkg = request.substring("@wordpress/".length);
            return [
                "wp",
                pkg.replace(/-([a-z])/g, (_: string, letter: string) => letter.toUpperCase()),
            ];
        }

        return (
            { react: "React", "react-dom": "ReactDOM", "react/jsx-runtime": "ReactJSXRuntime" }[
                request
            ] ?? null
        );
    }),
    defaultRequestToHandle: vi.fn((request: string) => {
        if (request.startsWith("@wordpress/")) {
            return "wp-" + request.substring("@wordpress/".length);
        }

        // Like the real helper, `react` and `react-dom` return undefined (use the package name).
        return request === "react/jsx-runtime" ? "react-jsx-runtime" : undefined;
    }),
}));

import { wordpressPlugin } from "../src/index.js";
import { shouldInjectHmr, createHmrCode } from "../src/externals/hmr.js";

describe("wordpressPlugin", () => {
    let plugin: Plugin;

    beforeEach(() => {
        plugin = wordpressPlugin();
    });

    describe("import transformation", () => {
        it("should transform named imports", () => {
            const code = `import { useState, useEffect } from '@wordpress/element';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const useState = wp.element.useState;");
            expect(result?.code).toContain("const useEffect = wp.element.useEffect;");
        });

        it("should transform aliased named imports", () => {
            const code = `import { useState as useStateWP } from '@wordpress/element';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const useStateWP = wp.element.useState;");
        });

        it("should transform namespace imports", () => {
            const code = `import * as element from '@wordpress/element';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const element = wp.element;");
        });

        it("should transform default imports", () => {
            const code = `import apiFetch from '@wordpress/api-fetch';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const apiFetch = wp.apiFetch;");
        });

        it("should transform side-effect imports", () => {
            const code = `import '@wordpress/block-editor';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toBe("");
        });

        it("should handle multiple imports", () => {
            const code = `
            import { useState } from '@wordpress/element';
            import apiFetch from '@wordpress/api-fetch';
            import * as blocks from '@wordpress/blocks';
          `.trim();

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const useState = wp.element.useState;");
            expect(result?.code).toContain("const apiFetch = wp.apiFetch;");
            expect(result?.code).toContain("const blocks = wp.blocks;");
        });

        it("should only transform files with supported extensions", () => {
            const code = `import { useState } from '@wordpress/element';`;

            const result = (plugin.transform as any)?.(code, "test.md");

            expect(result).toBeNull();
        });

        it("should transform default imports combined with named imports", () => {
            const code = `import apiFetch, { addQueryArgs as add } from '@wordpress/api-fetch';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result?.code).toContain("const apiFetch = wp.apiFetch;");
            expect(result?.code).toContain("const add = wp.apiFetch.addQueryArgs;");

            const aliased = (plugin.transform as any)?.(
                `import { default as fetch } from '@wordpress/api-fetch';`,
                "test.js",
            ) as TransformResult;

            expect(aliased?.code).toContain("const fetch = wp.apiFetch;");
        });

        it("should handle comments and special characters in import clauses", () => {
            const code = `import {
                createBlock, // creates a block
                /* a, b */ select as $$,
            } from '@wordpress/blocks';`;

            const result = (plugin.transform as any)?.(code, "test.js") as TransformResult;

            expect(result?.code).toContain("const createBlock = wp.blocks.createBlock;");
            expect(result?.code).toContain("const $$ = wp.blocks.select;");
            expect(result?.code).not.toContain("creates a block");
        });

        it("should drop type-only imports and specifiers", () => {
            const code = `
            import type { BlockConfiguration } from '@wordpress/blocks';
            import { type BlockEditProps, registerBlockType } from '@wordpress/blocks';
          `.trim();

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result?.code).toContain(
                "const registerBlockType = wp.blocks.registerBlockType;",
            );
            expect(result?.code).not.toContain("BlockConfiguration");
            expect(result?.code).not.toContain("BlockEditProps");
        });

        it("should preserve non-WordPress imports", () => {
            const code = `
            import { useState } from '@wordpress/element';
            import React from 'react';
            import styles from './styles.css';
          `.trim();

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const useState = wp.element.useState;");
            expect(result?.code).toContain("import React from 'react';");
            expect(result?.code).toContain("import styles from './styles.css';");
        });
    });

    describe("dependency tracking", () => {
        it("should track WordPress dependencies and generate manifest", () => {
            const code = `
            import { useState } from '@wordpress/element';
            import apiFetch from '@wordpress/api-fetch';
          `.trim();

            // Transform to trigger dependency tracking
            (plugin.transform as any)?.(code, "test.tsx");

            // Mock emitFile to capture dependencies
            const emitFile = vi.fn();
            if (plugin.generateBundle && typeof plugin.generateBundle === "function") {
                const context = {
                    emitFile,
                    meta: {},
                    /* eslint-disable @typescript-eslint/no-unused-vars */
                    warn: (_message: string) => {
                        /* intentionally empty for tests */
                    },
                    error: (_message: string) => {
                        /* intentionally empty for tests */
                    },
                    /* eslint-enable @typescript-eslint/no-unused-vars */
                };

                plugin.generateBundle.call(context as any, {} as any, {}, false);
            }

            expect(emitFile).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: "editor.deps.json",
                    originalFileName: "editor.deps.json",
                    type: "asset",
                    source: JSON.stringify(["wp-api-fetch", "wp-element"], null, 2),
                }),
            );
        });
    });

    describe("config", () => {
        it("should resolve React and rewrite WordPress imports during dev pre-bundling", () => {
            const [optimizer] = (plugin.config as any)({}, { command: "build" }).optimizeDeps
                .rolldownOptions.plugins;

            expect(optimizer.resolveId).toBeTypeOf("function");
            expect(optimizer.load).toBeTypeOf("function");
            expect(
                optimizer.transform(
                    `import { Path } from "@wordpress/primitives";`,
                    "/project/node_modules/@wordpress/icons/index.mjs",
                ).code,
            ).toContain("const Path = wp.primitives.Path;");
        });

        it("should leave React alone when JSX configuration is disabled", async () => {
            const plugin = wordpressPlugin({ jsx: false });
            const config = (plugin.config as any)({}, { command: "build" });

            expect(config.oxc).toBeUndefined();
            expect(config.optimizeDeps.rolldownOptions.plugins[0].resolveId("react")).toBeNull();
            expect(await (plugin.resolveId as any)("react", "/project/src/app.jsx")).toBeNull();
        });

        it("should let external mappings take precedence over React", async () => {
            const plugin = wordpressPlugin({
                externalMappings: { react: { global: ["React"], handle: "react" } },
            });

            expect(await (plugin.resolveId as any)("react", "/project/src/app.jsx")).toBe(
                "\0wordpress-global:react",
            );
            expect((plugin.load as any)("\0wordpress-global:react")).toBe(
                "module.exports = window.React;",
            );
        });
    });

    describe("global modules", () => {
        it("should resolve WordPress packages to modules that export their globals", async () => {
            expect(await (plugin.resolveId as any)("@wordpress/element")).toBe(
                "\0wordpress-global:@wordpress/element",
            );
            expect((plugin.load as any)("\0wordpress-global:@wordpress/element")).toBe(
                "module.exports = window.wp.element;",
            );

            (plugin.config as any)({}, { command: "serve" });

            expect((plugin.load as any)("\0wordpress-global:@wordpress/element")).toBe(
                "export default window.wp.element;",
            );
        });

        it("should track the script handles of resolved packages", async () => {
            await (plugin.resolveId as any)("@wordpress/blocks");

            const emitFile = vi.fn();
            (plugin.generateBundle as any).call({ emitFile }, {}, {}, false);

            expect(JSON.parse(emitFile.mock.calls[0][0].source)).toEqual(["wp-blocks"]);
        });

        it("should not resolve other or bundled packages", async () => {
            expect(await (plugin.resolveId as any)("@emotion/react")).toBeNull();
            expect(await (plugin.resolveId as any)("./local-file")).toBeNull();
            expect(await (plugin.resolveId as any)("@wordpress/icons")).toBeNull();
            expect(await (plugin.resolveId as any)("@wordpress/dataviews")).toBeNull();
            expect(
                await (plugin.resolveId as any)("@wordpress/components/build-style/style.css"),
            ).toBeNull();
        });

        it("should resolve WordPress packages required by dependencies during dev pre-bundling", () => {
            const [optimizer] = (plugin.config as any)({}, { command: "serve" }).optimizeDeps
                .rolldownOptions.plugins;

            expect(optimizer.resolveId("@wordpress/components")).toBe(
                "\0wordpress-global:@wordpress/components",
            );
            expect(optimizer.load("\0wordpress-global:@wordpress/components")).toBe(
                "module.exports = window.wp.components;",
            );
        });
    });

    describe("custom external mappings", () => {
        it("should transform named imports from custom packages", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            const code = `import { Field, FieldGroup } from 'acf-input';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const Field = acf.input.Field;");
            expect(result?.code).toContain("const FieldGroup = acf.input.FieldGroup;");
        });

        it("should transform default imports from custom packages", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "woocommerce-blocks": {
                        global: ["wc", "blocks"],
                        handle: "wc-blocks",
                    },
                },
            });

            const code = `import WCBlocks from 'woocommerce-blocks';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const WCBlocks = wc.blocks;");
        });

        it("should transform namespace imports from custom packages", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            const code = `import * as ACF from 'acf-input';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const ACF = acf.input;");
        });

        it("should transform aliased named imports from custom packages", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            const code = `import { Field as ACFField } from 'acf-input';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const ACFField = acf.input.Field;");
        });

        it("should handle side-effect imports from custom packages", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            const code = `import 'acf-input';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toBe("");
        });

        it("should track custom package dependencies in manifest", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                    "woocommerce-blocks": {
                        global: ["wc", "blocks"],
                        handle: "wc-blocks",
                    },
                },
            });

            const code = `
                import { Field } from 'acf-input';
                import WCBlocks from 'woocommerce-blocks';
                import { useState } from '@wordpress/element';
            `.trim();

            // Transform to trigger dependency tracking
            (plugin.transform as any)?.(code, "test.tsx");

            // Mock emitFile to capture dependencies
            const emitFile = vi.fn();
            if (plugin.generateBundle && typeof plugin.generateBundle === "function") {
                const context = {
                    emitFile,
                    meta: {},
                    /* eslint-disable @typescript-eslint/no-unused-vars */
                    warn: (_message: string) => {
                        /* intentionally empty for tests */
                    },
                    error: (_message: string) => {
                        /* intentionally empty for tests */
                    },
                    /* eslint-enable @typescript-eslint/no-unused-vars */
                };

                plugin.generateBundle.call(context as any, {} as any, {}, false);
            }

            expect(emitFile).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: "editor.deps.json",
                    source: JSON.stringify(["acf-input", "wc-blocks", "wp-element"], null, 2),
                }),
            );
        });

        it("should resolve mapped packages to their globals", async () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            expect(await (plugin.resolveId as any)("acf-input")).toBe(
                "\0wordpress-global:acf-input",
            );
            expect((plugin.load as any)("\0wordpress-global:acf-input")).toBe(
                "module.exports = window.acf.input;",
            );
            expect(await (plugin.resolveId as any)("some-other-package")).toBeNull();
        });

        it("should handle multiple custom packages in same file", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                    "woocommerce-blocks": {
                        global: ["wc", "blocks"],
                        handle: "wc-blocks",
                    },
                },
            });

            const code = `
                import { Field } from 'acf-input';
                import WCBlocks from 'woocommerce-blocks';
            `.trim();

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const Field = acf.input.Field;");
            expect(result?.code).toContain("const WCBlocks = wc.blocks;");
        });

        it("should preserve non-custom imports", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            const code = `
                import { Field } from 'acf-input';
                import React from 'react';
                import styles from './styles.css';
            `.trim();

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const Field = acf.input.Field;");
            expect(result?.code).toContain("import React from 'react';");
            expect(result?.code).toContain("import styles from './styles.css';");
        });

        it("should handle packages with special characters in names", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "@my/scoped-package": {
                        global: ["myPackage"],
                        handle: "my-scoped-package",
                    },
                },
            });

            const code = `import { Component } from '@my/scoped-package';`;

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const Component = myPackage.Component;");
        });

        it("should work with both custom and WordPress packages", () => {
            const plugin = wordpressPlugin({
                externalMappings: {
                    "acf-input": {
                        global: ["acf", "input"],
                        handle: "acf-input",
                    },
                },
            });

            const code = `
                import { Field } from 'acf-input';
                import { useState } from '@wordpress/element';
            `.trim();

            const result = (plugin.transform as any)?.(code, "test.tsx") as TransformResult;

            expect(result).toBeDefined();
            expect(result?.code).toContain("const Field = acf.input.Field;");
            expect(result?.code).toContain("const useState = wp.element.useState;");
        });
    });
});

describe("shouldInjectHmr", () => {
    it("should return true when enabled and id matches string pattern", () => {
        expect(
            shouldInjectHmr("const x = 1;", "src/editor.ts", {
                enabled: true,
                editorPattern: "editor",
            }),
        ).toBe(true);
    });

    it("should return true when enabled and id matches regex pattern", () => {
        expect(
            shouldInjectHmr("const x = 1;", "src/editor.ts", {
                enabled: true,
                editorPattern: /editor/,
            }),
        ).toBe(true);
    });

    it("should return false when disabled", () => {
        expect(
            shouldInjectHmr("const x = 1;", "src/editor.ts", {
                enabled: false,
                editorPattern: "editor",
            }),
        ).toBe(false);
    });

    it("should return false when id does not match pattern", () => {
        expect(
            shouldInjectHmr("const x = 1;", "src/app.ts", {
                enabled: true,
                editorPattern: "editor",
            }),
        ).toBe(false);
    });

    it("should return false when code already contains HMR snippet", () => {
        expect(
            shouldInjectHmr('import.meta.hot.on("vite:beforeUpdate", () => {})', "src/editor.ts", {
                enabled: true,
                editorPattern: "editor",
            }),
        ).toBe(false);
    });
});

describe("createHmrCode", () => {
    it("should include the iframe name in the generated code", () => {
        const code = createHmrCode("editor-canvas");

        expect(code).toContain('iframe[name="editor-canvas"]');
    });

    it("should use a custom iframe name", () => {
        const code = createHmrCode("my-custom-iframe");

        expect(code).toContain('iframe[name="my-custom-iframe"]');
    });

    it("should include import.meta.hot guard", () => {
        const code = createHmrCode("editor-canvas");

        expect(code).toContain("import.meta.hot");
    });

    it("should listen for vite:beforeUpdate events", () => {
        const code = createHmrCode("editor-canvas");

        expect(code).toContain("vite:beforeUpdate");
    });
});
