import {
    defaultRequestToExternal,
    defaultRequestToHandle,
} from "@wordpress/dependency-extraction-webpack-plugin/lib/util";
import type { ConfigEnv, Plugin as VitePlugin, ResolvedConfig, UserConfig } from "vite";
import type { WordPressPluginConfig } from "../types.js";
import { SUPPORTED_EXTENSIONS } from "../constants.js";
import { isExemptPackage } from "../utils.js";
import { resolveImport } from "./transform.js";
import { createHmrCode, shouldInjectHmr } from "./hmr.js";
import { REACT_HANDLES, wordpressReact } from "./react.js";

/**
 * Transform WordPress imports into global references and
 * generate a dependency manifest for enqueuing.
 */
export function wordpressPlugin(config: WordPressPluginConfig = {}): VitePlugin {
    const extensions = config.extensions ?? SUPPORTED_EXTENSIONS;
    const externalMappings = config.externalMappings ?? {};
    const dependencies = new Set<string>();

    const hmrConfig = {
        enabled: true,
        editorPattern: /editor/ as string | RegExp,
        iframeName: "editor-canvas",
        ...config.hmr,
    };

    const hmrCode = createHmrCode(hmrConfig.iframeName);

    // With the default JSX (WordPress's createElement), code renders with WordPress's
    // React, so React imports use it too. With `jsx: false`, React is left alone.
    const handleReact = config.jsx !== false;
    let root = process.cwd();
    let command = "build";
    const react = wordpressReact(
        () => root,
        () => REACT_HANDLES.forEach((h) => dependencies.add(h)),
    );

    const GLOBAL_PREFIX = "\0wordpress-global:";

    /**
     * The global and script handle for a WordPress or mapped package.
     */
    const globalFor = (id: string): { global: string[]; handle: string } | null => {
        if (id in externalMappings) return externalMappings[id];

        if (!id.startsWith("@wordpress/") || isExemptPackage(id)) return null;

        const [global, handle] = [defaultRequestToExternal(id), defaultRequestToHandle(id)];

        return global && handle ? { global: [global].flat(), handle } : null;
    };

    /**
     * Resolve imports the rewrite below doesn't catch (e.g. `require()` in dependencies,
     * `export … from`, minified code) to a module that exports the global.
     */
    const resolveGlobal = (id: string): string | null => {
        // Subpaths (e.g. @wordpress/components/build-style/style.css) are never scripts.
        if (id.startsWith("@wordpress/") && id.split("/").length > 2) return null;

        const wordpressGlobal = globalFor(id);

        if (!wordpressGlobal) return null;

        dependencies.add(wordpressGlobal.handle);

        return `${GLOBAL_PREFIX}${id}`;
    };

    const loadGlobal = (id: string, commonjs: boolean): string | null => {
        if (!id.startsWith(GLOBAL_PREFIX)) return null;

        const global = `window.${globalFor(id.slice(GLOBAL_PREFIX.length))!.global.join(".")}`;

        return commonjs ? `module.exports = ${global};` : `export default ${global};`;
    };

    /**
     * Rewrite WordPress and mapped imports into global references.
     */
    const rewriteImports = (code: string, id: string): string | null => {
        const cleanId = id.split("?")[0];
        if (!extensions.some((ext) => cleanId.endsWith(ext))) return null;

        let transformedCode = code;

        // Handle custom external mappings
        for (const [packageName, mapping] of Object.entries(externalMappings)) {
            const customImportRegex = new RegExp(
                `^[\\s\\n]*import[\\s\\n]+(?:([^;'"]+?)[\\s\\n]+from[\\s\\n]+)?['"]${packageName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"][\\s\\n]*;?`,
                "gm",
            );
            let match;

            while ((match = customImportRegex.exec(code)) !== null) {
                const [fullMatch, imports] = match;
                dependencies.add(mapping.handle);

                const replacement = resolveImport(imports, mapping.global);

                if (replacement) {
                    transformedCode = transformedCode.replace(fullMatch, () => replacement);
                } else {
                    transformedCode = transformedCode.replace(fullMatch, "");
                }
            }
        }

        // Handle WordPress imports
        const importRegex =
            /^[\s\n]*import[\s\n]+(?:([^;'"]+?)[\s\n]+from[\s\n]+)?['"]@wordpress\/([^'"]+)['"][\s\n]*;?/gm;

        let match;

        while ((match = importRegex.exec(code)) !== null) {
            const [fullMatch, imports, pkg] = match;

            const wordpressGlobal = globalFor(`@wordpress/${pkg}`);

            if (!wordpressGlobal) continue;

            dependencies.add(wordpressGlobal.handle);

            const replacement = resolveImport(imports, wordpressGlobal.global);

            if (replacement) {
                transformedCode = transformedCode.replace(fullMatch, () => replacement);
            } else {
                transformedCode = transformedCode.replace(fullMatch, "");
            }
        }

        return transformedCode;
    };

    return {
        name: "wordpress-plugin",
        enforce: "pre",

        config(_config: UserConfig, env: ConfigEnv) {
            command = env.command;

            return {
                // Dev pre-bundling doesn't run this plugin, so give it the same
                // WordPress import rewriting and React resolution.
                optimizeDeps: {
                    rolldownOptions: {
                        plugins: [
                            {
                                name: "wordpress-plugin:optimize-deps",
                                resolveId(
                                    this: ThisParameterType<typeof react.resolveId>,
                                    source: string,
                                    importer?: string,
                                    options?: { scan?: boolean },
                                ) {
                                    return (
                                        resolveGlobal(source) ??
                                        (handleReact
                                            ? react.resolveId.call(this, source, importer, options)
                                            : null)
                                    );
                                },
                                load: (id: string) =>
                                    loadGlobal(id, true) ?? (handleReact ? react.load(id) : null),
                                transform: (code: string, id: string) => {
                                    const result = rewriteImports(code, id);
                                    return result === null ? null : { code: result };
                                },
                            },
                        ],
                    },
                },
                ...(handleReact && {
                    oxc: {
                        jsx: {
                            runtime: "classic" as const,
                            pragma: config.jsxFactory ?? "wp.element.createElement",
                            pragmaFrag: config.jsxFragment ?? "wp.element.Fragment",
                        },
                    },
                }),
            };
        },

        configResolved(resolvedConfig: ResolvedConfig) {
            root = resolvedConfig.root;
        },

        async resolveId(id: string, importer?: string, options?: object) {
            const globalId = resolveGlobal(id);

            if (globalId) return globalId;

            if (!handleReact) return null;

            return react.resolveId.call(this, id, importer, options);
        },

        load(id: string) {
            const global = loadGlobal(id, command !== "serve");

            if (global) return global;

            if (!handleReact) return null;

            return command === "serve" ? react.loadModule(id) : react.load(id);
        },

        transform(code: string, id: string) {
            let transformedCode = rewriteImports(code, id);

            if (transformedCode === null) return null;

            if (shouldInjectHmr(transformedCode, id, hmrConfig)) {
                transformedCode = `${transformedCode}\n${hmrCode}`;
            }

            return {
                code: transformedCode,
                map: null,
                moduleType: "js",
            };
        },

        generateBundle() {
            this.emitFile({
                type: "asset",
                name: "editor.deps.json",
                originalFileName: "editor.deps.json",
                source: JSON.stringify([...dependencies].sort(), null, 2),
            });
        },
    };
}
