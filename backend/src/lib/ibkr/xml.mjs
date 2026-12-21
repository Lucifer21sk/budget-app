const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const invalid = () => new Error("Invalid or unsupported Flex XML");
export class FlexXmlLimitError extends Error {}

function unescape(value) {
    if (/&(?!#x[0-9a-f]+;|#\d+;|(?:amp|lt|gt|quot|apos);)/i.test(value)) throw invalid();
    return value.replace(/&([^;]+);/g, (_, entity) => {
        if (Object.hasOwn(entities, entity)) return entities[entity];
        if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
        if (entity.startsWith("#")) return String.fromCodePoint(Number(entity.slice(1)));
        throw invalid();
    });
}

// Flex XML has mixed section names but no DTD. Parse only the XML subset used
// by Flex, with no external resolution or entity declarations.
export function parseXml(xml) {
    if (typeof xml !== "string") throw invalid();
    if (xml.length > 650_000) throw new FlexXmlLimitError();
    const tokens = /<!--(?:[^-]|-(?!-))*-->|<\?xml\s+[^?]*\?>|<\/[\w:.-]+\s*>|<[\w:.-]+(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gy;
    const attribute = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/gy;
    const stack = [];
    let root;
    let cursor = 0;
    let nodes = 0;
    while (cursor < xml.length) {
        tokens.lastIndex = cursor;
        const match = tokens.exec(xml);
        if (!match) throw invalid();
        const token = match[0];
        cursor = tokens.lastIndex;
        if (token.startsWith("<!--")) continue;
        if (token.startsWith("<?")) {
            if (root) throw invalid();
            continue;
        }
        if (token.startsWith("</")) {
            if (stack.pop()?.name !== token.slice(2, -1).trim()) throw invalid();
        } else if (token.startsWith("<")) {
            if (++nodes > 8_000 || stack.length > 20) throw new FlexXmlLimitError();
            const name = /^<([\w:.-]+)/.exec(token)[1];
            const selfClosing = token.endsWith("/>");
            const attributes = token.slice(name.length + 1, selfClosing ? -2 : -1).trimEnd();
            const attrs = Object.create(null);
            let offset = 0;
            while (offset < attributes.length) {
                attribute.lastIndex = offset;
                const pair = attribute.exec(attributes);
                if (!pair || Object.hasOwn(attrs, pair[1])) throw invalid();
                attrs[pair[1]] = unescape(pair[2] ?? pair[3]);
                offset = attribute.lastIndex;
            }
            const node = { name, attrs, children: [], text: "" };
            const parent = stack.at(-1);
            if (parent) parent.children.push(node);
            else if (!root) root = node;
            else throw invalid();
            if (!selfClosing) stack.push(node);
        } else if (token.trim()) {
            if (!stack.length) throw invalid();
            stack.at(-1).text += unescape(token);
        }
    }
    if (stack.length || !root) throw invalid();
    return root;
}

export const child = (node, name) => node?.children.find(item => item.name === name);
