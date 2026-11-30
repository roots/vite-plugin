/**
 * Resolve an import clause (e.g. `a, { b as c }`) into global variable assignments.
 */
export function resolveImport(imports: string | undefined, globalPath: string[]): string | null {
    if (!imports) return null;

    const clause = imports.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").trim();

    // Type-only imports have no runtime value.
    if (/^type\s/.test(clause)) return "";

    const path = globalPath.join(".");
    const statements: string[] = [];
    const named = clause.match(/{([^}]*)}/)?.[1];

    // Default and namespace imports.
    for (const part of clause.replace(/{[^}]*}/, "").split(",")) {
        const binding = part.trim().replace(/^\*\s+as\s+/, "");

        if (binding) statements.push(`const ${binding} = ${path};`);
    }

    for (const specifier of named?.split(",") ?? []) {
        const [name, alias = name] = specifier.trim().split(/\s+as\s+/);

        if (!name || /^type\s/.test(name)) continue;

        statements.push(`const ${alias} = ${name === "default" ? path : `${path}.${name}`};`);
    }

    return statements.join("\n");
}
