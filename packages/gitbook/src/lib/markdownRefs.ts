import type { Definition, Html, Image, Root } from 'mdast';
import { parseFragment } from 'parse5';
import { visit } from 'unist-util-visit';

type ResolveUrl = (url: string) => Promise<string | null>;

/**
 * Minimal structural view of parse5's tree: enough to walk children and read
 * attribute source locations.
 */
interface HtmlNode {
    attrs?: Array<{ name: string; value: string }>;
    childNodes?: HtmlNode[];
    content?: HtmlNode;
    sourceCodeLocation?: {
        attrs?: Record<string, { startOffset: number; endOffset: number }>;
    } | null;
}

interface UrlAttribute {
    /** Offsets of the attribute value within the original HTML string. */
    start: number;
    end: number;
    /** Decoded attribute value (character references resolved by the parser). */
    url: string;
    quote: string;
}

/**
 * Escape a resolved URL for an HTML attribute so that parsing the attribute
 * back yields exactly the resolver's URL (`&` must not form entities, quotes
 * must not terminate the value).
 */
function escapeHtmlAttrUrl(url: string, quote: string): string {
    const escaped = url.replaceAll('&', '&amp;');
    if (quote === '"') {
        return escaped.replaceAll('"', '&quot;');
    }
    if (quote === "'") {
        return escaped.replaceAll("'", '&#39;');
    }
    // Unquoted values additionally end at whitespace and friends.
    return escaped.replace(/["'\s>=`<]/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * Collect the source spans of `href`/`src` attribute values, using the HTML
 * tokenizer's positions. Tag-shaped text inside comments, raw-text elements
 * (script, style, textarea) or other attribute values never produces
 * attributes, so it can never be collected here.
 */
function collectUrlAttributes(node: HtmlNode, source: string, out: UrlAttribute[]): void {
    const attrLocations = node.sourceCodeLocation?.attrs;
    if (node.attrs && attrLocations) {
        for (const attr of node.attrs) {
            if (attr.name !== 'href' && attr.name !== 'src') {
                continue;
            }
            const location = attrLocations[attr.name];
            if (!location) {
                continue;
            }
            const text = source.slice(location.startOffset, location.endOffset);
            // name = "value" | name = 'value' | name = value | name (boolean, skipped)
            const match = text.match(/^([^=]*=\s*)(["']?)([\s\S]*?)\2$/);
            if (!match || match[3] === undefined) {
                continue;
            }
            const prefix = match[1] ?? '';
            const quote = match[2] ?? '';
            out.push({
                start: location.startOffset + prefix.length + quote.length,
                end: location.endOffset - quote.length,
                url: attr.value,
                quote,
            });
        }
    }
    for (const child of node.childNodes ?? []) {
        collectUrlAttributes(child, source, out);
    }
    if (node.content) {
        collectUrlAttributes(node.content, source, out);
    }
}

/**
 * Rewrite URLs found in href/src attributes of a raw HTML string, splicing
 * replacements into the original string so that every other byte is preserved.
 *
 * `resolveUrl` decides the fate of each URL: return the rewritten URL, or
 * null to leave the attribute untouched (external links, anchors, or values
 * that are not content refs).
 */
export async function rewriteHtmlRefs(html: string, resolveUrl: ResolveUrl): Promise<string> {
    // Cheap prefilter: most html nodes carry no URL attributes at all.
    if (!/(?:href|src)\s*=/i.test(html)) {
        return html;
    }

    const tree = parseFragment(html, { sourceCodeLocationInfo: true }) as unknown as HtmlNode;
    const targets: UrlAttribute[] = [];
    collectUrlAttributes(tree, html, targets);

    if (targets.length === 0) {
        return html;
    }

    const resolutions = await Promise.all(
        targets.map(async (target) => ({ target, resolved: await resolveUrl(target.url) }))
    );

    // Splice from the end so earlier offsets stay valid.
    resolutions.sort((a, b) => b.target.start - a.target.start);
    let result = html;
    for (const { target, resolved } of resolutions) {
        if (resolved !== null) {
            result =
                result.slice(0, target.start) +
                escapeHtmlAttrUrl(resolved, target.quote) +
                result.slice(target.end);
        }
    }
    return result;
}

/**
 * Rewrite internal content refs carried by nodes the link visitor never
 * reaches: `image` and `definition` urls, and href/src attributes inside raw
 * `html` nodes. `link` nodes are handled by the caller.
 */
export async function rewriteTreeRefs(tree: Root, resolveUrl: ResolveUrl): Promise<void> {
    const pending: Array<Promise<void>> = [];

    visit(tree, 'image', (node: Image) => {
        pending.push(
            resolveUrl(node.url).then((resolved) => {
                if (resolved !== null) {
                    node.url = resolved;
                }
            })
        );
    });

    visit(tree, 'definition', (node: Definition) => {
        pending.push(
            resolveUrl(node.url).then((resolved) => {
                if (resolved !== null) {
                    node.url = resolved;
                }
            })
        );
    });

    visit(tree, 'html', (node: Html) => {
        pending.push(
            rewriteHtmlRefs(node.value, resolveUrl).then((value) => {
                node.value = value;
            })
        );
    });

    if (pending.length > 0) {
        await Promise.all(pending);
    }
}
