import { createRequire } from "module";
import path from "path";

/**
 * React packages that WordPress provides as globals.
 */
const REACT_GLOBALS: Record<string, string> = {
    react: "React",
    "react-dom": "ReactDOM",
    "react-dom/client": "ReactDOM",
    "react/jsx-runtime": "ReactJSXRuntime",
};

/**
 * WordPress script handles that provide the React globals.
 */
export const REACT_HANDLES = ["react", "react-dom", "react-jsx-runtime"];

const PREFIX = "\0wordpress-react:";

/**
 * React's own packages import each other and must keep the bundled copy.
 */
const REACT_INTERNALS = /[\\/]node_modules[\\/](react|react-dom)[\\/]/;

/**
 * Whether WordPress's React is on the page.
 */
const USE_WORDPRESS = `typeof window !== "undefined" && !!(window.React && window.ReactDOM && window.ReactJSXRuntime)`;

interface ResolveContext {
    resolve(
        source: string,
        importer?: string,
        options?: object,
    ): Promise<{ id: string; external?: boolean | string } | null>;
}

/**
 * Resolve React to a module that uses WordPress's React when it's on the page and the
 * bundled copy otherwise, so every React library shares WordPress's React in the editor.
 */
export function wordpressReact(root: () => string, onUse: () => void) {
    const importers = new Map<string, string | undefined>();

    const parse = (id: string) => {
        const [source, file] = id.slice(PREFIX.length).split(/\|(.*)/s);
        return { source, file, global: `window.${REACT_GLOBALS[source]}` };
    };

    return {
        async resolveId(
            this: ResolveContext,
            source: string,
            importer?: string,
            options?: { scan?: boolean },
        ) {
            if (!(source in REACT_GLOBALS) || (importer && REACT_INTERNALS.test(importer))) {
                return null;
            }

            const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });

            // Leave React that's externalized (e.g. SSR) alone, and let Vite's dependency
            // scan see it so it's pre-bundled up front instead of after a reload.
            if (resolved?.external || (resolved && options?.scan)) return null;

            const id = `${PREFIX}${source}|${resolved?.id ?? ""}`;

            importers.set(id, importer);
            onUse();

            return id;
        },

        /**
         * CommonJS, so the bundler's interop handles every import form (builds and
         * dev pre-bundling). Without React installed, only WordPress's React is used.
         */
        load(id: string) {
            if (!id.startsWith(PREFIX)) return null;

            const { file, global } = parse(id);
            const bundled = file ? `require(${JSON.stringify(file)})` : global;

            return `module.exports = ${USE_WORDPRESS} ? ${global} : ${bundled};`;
        },

        /**
         * ES module with named exports, for source served by the dev server.
         */
        loadModule(id: string) {
            if (!id.startsWith(PREFIX)) return null;

            const { source, file, global } = parse(id);
            const importer = importers.get(id)?.split("?")[0];
            const from =
                importer && path.isAbsolute(importer)
                    ? importer
                    : path.join(root(), "package.json");

            let names: string[] = [];

            try {
                names = Object.keys(createRequire(from)(source)).filter(
                    (name) => name !== "default" && /^[A-Za-z_$][\w$]*$/.test(name),
                );
            } catch {
                // React isn't installed: only the default export is available.
            }

            return [
                file ? `import * as bundled from ${JSON.stringify(file)};` : "",
                `const mod = ${USE_WORDPRESS} ? ${global} : ${file ? "(bundled.default ?? bundled)" : global};`,
                `export default mod;`,
                names.length ? `export const { ${names.join(", ")} } = mod;` : "",
            ].join("\n");
        },
    };
}
