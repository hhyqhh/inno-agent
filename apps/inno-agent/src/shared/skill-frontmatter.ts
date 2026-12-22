/** Parse simple key-value SKILL.md frontmatter fields (preserving first occurrence). */
export function parseSkillFrontmatter(content: string): Record<string, string | boolean> {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
	if (!match) return {};
	const fm: Record<string, string | boolean> = {};
	for (const line of match[1].split("\n")) {
		const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
		if (!kv) continue;
		const raw = kv[2].trim();
		if (kv[1] in fm) continue; // 保留第一个值（标准YAML行为）
		fm[kv[1]] = raw === "true" ? true : raw === "false" ? false : raw.replace(/^["']|["']$/g, "");
	}
	return fm;
}

/** Read the small subset of SKILL.md frontmatter needed by the UI (supports YAML block scalars). */
export function extractFrontmatterFields(content: string): { description: string; category: string; version: string } {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---/);
	if (!fmMatch) return { description: "", category: "", version: "" };
	const lines = fmMatch[1].split("\n");
	const extractField = (key: string): string => {
		const re = new RegExp(`^${key}:\\s*(.*)$`);
		for (let i = 0; i < lines.length; i++) {
			const match = lines[i].match(re);
			if (!match) continue;
			const inline = match[1].trim();
			if (/^[>|][+-]?\s*$/.test(inline)) {
				const block: string[] = [];
				for (let j = i + 1; j < lines.length; j++) {
					if (/^\s+\S/.test(lines[j]) || lines[j].trim() === "") block.push(lines[j].trim());
					else break;
				}
				return block.join(" ").replace(/\s+/g, " ").trim();
			}
			return inline.replace(/^["']|["']$/g, "").trim();
		}
		return "";
	};
	return {
		description: extractField("description"),
		category: extractField("category"),
		version: extractField("version"),
	};
}
