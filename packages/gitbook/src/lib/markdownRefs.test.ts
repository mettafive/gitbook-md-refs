import { describe, expect, it } from 'bun:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm';
import { toMarkdown } from 'mdast-util-to-markdown';
import { gfm } from 'micromark-extension-gfm';
import { parseFragment } from 'parse5';
import { rewriteHtmlRefs, rewriteTreeRefs } from './markdownRefs';

/** Resolver used across tests: rewrites known refs, marks one broken, skips the rest. */
async function resolve(url: string): Promise<string | null> {
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('#')) {
        return null;
    }
    if (url === '/pages/gone') {
        return 'broken://pages/gone';
    }
    if (url === '/pages/quoted') {
        return 'https://docs.example.com/a "quoted" path';
    }
    if (url === '/pages/squoted') {
        return "https://docs.example.com/a'path";
    }
    if (url === '/pages/dollar') {
        return 'https://docs.example.com/$&/x';
    }
    if (url === '/pages/amp') {
        return 'https://docs.example.com/?a=1&notin;b=2';
    }
    if (url.startsWith('/pages/') || url.startsWith('/spaces/') || url.startsWith('/files/')) {
        return `https://docs.example.com/resolved${url}`;
    }
    return null;
}

describe('rewriteHtmlRefs', () => {
    it('rewrites every href in a card table', async () => {
        const html =
            '<table data-view="cards"><tbody>' +
            '<tr><td><a href="/pages/abc">One</a></td></tr>' +
            '<tr><td><a href="/spaces/s1/pages/def">Two</a></td></tr>' +
            '</tbody></table>';

        const result = await rewriteHtmlRefs(html, resolve);

        expect(result).toContain('href="https://docs.example.com/resolved/pages/abc"');
        expect(result).toContain('href="https://docs.example.com/resolved/spaces/s1/pages/def"');
        expect(result).not.toContain('href="/pages/');
    });

    it('rewrites img src inside a figure', async () => {
        const html =
            '<figure><img src="/files/1bFeKYe5" alt="A screenshot"><figcaption></figcaption></figure>';

        const result = await rewriteHtmlRefs(html, resolve);

        expect(result).toContain('src="https://docs.example.com/resolved/files/1bFeKYe5"');
        expect(result).toContain('alt="A screenshot"');
    });

    it('leaves external URLs and anchors untouched', async () => {
        const html = '<a href="https://example.com/page">Ext</a><a href="#section">Anchor</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('marks unresolvable refs with the broken scheme', async () => {
        const html = '<a href="/pages/gone">Missing</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<a href="broken://pages/gone">Missing</a>'
        );
    });

    it('handles single-quoted attributes', async () => {
        const html = "<a href='/pages/abc'>One</a>";

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            "<a href='https://docs.example.com/resolved/pages/abc'>One</a>"
        );
    });

    it('handles unquoted attribute values', async () => {
        const html = '<a href=/pages/abc>One</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<a href=https://docs.example.com/resolved/pages/abc>One</a>'
        );
    });

    it('returns HTML without href/src attributes unchanged', async () => {
        const html = '<details><summary>Plain</summary>Body</details>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('leaves data-* attributes untouched', async () => {
        const html = '<div data-href="/pages/abc" data-src="/files/abc">Card</div>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('matches attribute names case-insensitively', async () => {
        const html = '<a HREF="/pages/abc">One</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<a HREF="https://docs.example.com/resolved/pages/abc">One</a>'
        );
    });

    it('handles whitespace around the equals sign', async () => {
        const html = '<a href = "/pages/abc">One</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<a href = "https://docs.example.com/resolved/pages/abc">One</a>'
        );
    });

    it('handles angle brackets inside quoted attribute values', async () => {
        const html = '<img alt="1 > 0" src="/files/abc">';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<img alt="1 > 0" src="https://docs.example.com/resolved/files/abc">'
        );
    });

    it('leaves tag-shaped text inside HTML comments untouched', async () => {
        const html = '<!-- <a href="/pages/abc">disabled</a> --><a href="/pages/abc">One</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<!-- <a href="/pages/abc">disabled</a> --><a href="https://docs.example.com/resolved/pages/abc">One</a>'
        );
    });

    it('leaves tag-shaped text inside script untouched', async () => {
        const html = '<script>const template = \'<a href="/pages/abc">link</a>\';</script>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('leaves tag-shaped text inside textarea untouched', async () => {
        const html = '<textarea><img src="/files/abc"></textarea>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('leaves attribute-shaped text inside other attribute values untouched', async () => {
        const html =
            '<img alt="Example: href=\'/pages/decoy\'" src="/files/real">' +
            '<div data-template=\'<img src="/files/abc">\' title="see src=&quot;/files/x&quot;">card</div>';

        const result = await rewriteHtmlRefs(html, resolve);

        expect(result).toContain('src="https://docs.example.com/resolved/files/real"');
        expect(result).toContain('alt="Example: href=\'/pages/decoy\'"');
        expect(result).toContain('data-template=\'<img src="/files/abc">\'');
    });

    it('leaves srcdoc content untouched', async () => {
        const html = '<iframe srcdoc=\'<a href="/pages/abc">x</a>\'></iframe>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('escapes resolved URLs so parsing the attribute recovers them exactly', async () => {
        const doubleQuoted = '<a href="/pages/quoted">One</a>';
        expect(await rewriteHtmlRefs(doubleQuoted, resolve)).toBe(
            '<a href="https://docs.example.com/a &quot;quoted&quot; path">One</a>'
        );

        const singleQuoted = "<a href='/pages/squoted'>Two</a>";
        expect(await rewriteHtmlRefs(singleQuoted, resolve)).toBe(
            "<a href='https://docs.example.com/a&#39;path'>Two</a>"
        );
    });

    it('escapes ampersands so entity-shaped URL parts survive HTML parsing', async () => {
        const html = '<img src="/pages/amp">';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<img src="https://docs.example.com/?a=1&amp;notin;b=2">'
        );
    });

    it('keeps $ sequences in resolved URLs literal', async () => {
        const html = '<a href="/pages/dollar">One</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<a href="https://docs.example.com/$&amp;/x">One</a>'
        );
    });

    it('resolves entity-encoded attribute values via their decoded form', async () => {
        const html = '<a href="&#x2F;pages/abc">x</a>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<a href="https://docs.example.com/resolved/pages/abc">x</a>'
        );
    });

    it('reparsing a rewritten attribute yields exactly the resolver URL', async () => {
        const cases: Array<[string, string]> = [
            ['<a href="/pages/quoted">x</a>', 'https://docs.example.com/a "quoted" path'],
            ["<a href='/pages/squoted'>x</a>", "https://docs.example.com/a'path"],
            ['<img src="/pages/amp">', 'https://docs.example.com/?a=1&notin;b=2'],
            ['<a href=/pages/dollar>x</a>', 'https://docs.example.com/$&/x'],
        ];
        for (const [html, expected] of cases) {
            const result = await rewriteHtmlRefs(html, resolve);
            const parsed = parseFragment(result) as unknown as {
                childNodes: Array<{ attrs?: Array<{ name: string; value: string }> }>;
            };
            const attr = parsed.childNodes[0]?.attrs?.find(
                (candidate) => candidate.name === 'href' || candidate.name === 'src'
            );
            expect(attr?.value).toBe(expected);
        }
    });

    it('rewrites refs inside a partial table fragment', async () => {
        const html = '<tr><td><a href="/pages/abc">Guide</a></td></tr>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(
            '<tr><td><a href="https://docs.example.com/resolved/pages/abc">Guide</a></td></tr>'
        );
    });

    it('leaves noscript content untouched (parsed as raw text)', async () => {
        const html = '<noscript><a href="/pages/abc">x</a></noscript>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });

    it('round-trips adversarial HTML byte-identically when nothing resolves', async () => {
        const html =
            '<!-- <a href="/x"> --><script>let a = \'<img src="/y">\';</script>' +
            '<div title=\'href="/z"\' data-hidden data-x="1 > 0">text</div><textarea><a href="/w">t</a></textarea>';

        expect(await rewriteHtmlRefs(html, resolve)).toBe(html);
    });
});

describe('rewriteTreeRefs', () => {
    // Verbatim shapes from serialized production pages: a card table
    // (docs.phocassoftware.com homepage) and a figure (GitBook's own docs).
    const fixture = [
        '# Page',
        '',
        '<table data-view="cards"><thead><tr><th align="center"></th><th data-hidden data-card-target data-type="content-ref"></th><th data-hidden data-card-cover data-type="image">Cover image</th></tr></thead><tbody><tr><td align="center"><strong>Analytics</strong></td><td><a href="/spaces/itAvDF3MljQXV0rjHRP7">/spaces/itAvDF3MljQXV0rjHRP7</a></td><td><a href="/files/5clcEJRySKo4WejKRatl">cover</a></td></tr></tbody></table>',
        '',
        '<figure><img src="/files/MNWX7498k8mPYo6bgjPF" alt="A GitBook screenshot showing the available content blocks"><figcaption><p>GitBook\'s built in content blocks.</p></figcaption></figure>',
        '',
        '![diagram](/files/abc123)',
        '',
        '![gone](/pages/gone)',
        '',
        '[A markdown link](https://example.com/external)',
        '',
        '```html',
        '<a href="/pages/abc">a documented example</a>',
        '```',
    ].join('\n');

    it('resolves refs in html and image nodes of a serialized page', async () => {
        const tree = fromMarkdown(fixture);
        await rewriteTreeRefs(tree, resolve);
        const output = toMarkdown(tree);

        // Card and cover hrefs resolved
        expect(output).toContain(
            'href="https://docs.example.com/resolved/spaces/itAvDF3MljQXV0rjHRP7"'
        );
        expect(output).toContain(
            'href="https://docs.example.com/resolved/files/5clcEJRySKo4WejKRatl"'
        );
        // Figure src resolved
        expect(output).toContain(
            'src="https://docs.example.com/resolved/files/MNWX7498k8mPYo6bgjPF"'
        );
        // Markdown-native image resolved; unresolvable image marked broken
        expect(output).toContain('![diagram](https://docs.example.com/resolved/files/abc123)');
        expect(output).toContain('![gone](broken://pages/gone)');
        // No raw refs remain in attributes (outside code fences, which keep theirs)
        const outsideFences = output.replace(/```[\s\S]*?```/g, '');
        expect(outsideFences).not.toMatch(/(?:href|src)="\/(?:pages|spaces|files)\//);
        // Structural data-* attributes and text content are untouched
        expect(output).toContain('<th data-hidden data-card-target data-type="content-ref">');
        expect(output).toContain('>/spaces/itAvDF3MljQXV0rjHRP7</a>');
        expect(output).toContain('[A markdown link](https://example.com/external)');
        // Code fences documenting the syntax are untouched
        expect(output).toContain('<a href="/pages/abc">a documented example</a>');
    });

    it('resolves reference-style definitions', async () => {
        const tree = fromMarkdown('[page][p]\n\n[p]: /pages/abc');
        await rewriteTreeRefs(tree, resolve);
        const output = toMarkdown(tree);

        expect(output).toContain('[p]: https://docs.example.com/resolved/pages/abc');
        expect(output).toContain('[page][p]');
    });
});

describe('rewrite invariant', () => {
    const PREFIX = 'https://docs.example.com/resolved';

    // Byte level: stripping the resolver's prefix from the output reproduces
    // the unmodified parse -> serialize round-trip exactly.
    it.each([
        ['markdown image', '![diagram](/files/abc123)'],
        ['raw html figure', '<figure><img src="/files/abc"><figcaption>c</figcaption></figure>'],
        ['reference-style definition', '[page][p]\n\n[p]: /pages/abc'],
        [
            'image between escaped markdown',
            '\\# not a heading\n\n![shot](/files/abc)\n\n\\- not a list',
        ],
    ])('only destinations change, byte level: %s', async (_label, source) => {
        const baseline = toMarkdown(fromMarkdown(source));
        const tree = fromMarkdown(source);
        await rewriteTreeRefs(tree, resolve);
        const output = toMarkdown(tree);

        expect(output.replaceAll(PREFIX, '')).toBe(baseline);
    });

    // Semantic level: serializers may legally re-dress surrounding output when
    // destination lengths change (GFM table padding is the canonical case), so
    // the invariant that always holds is on the parsed tree, not the bytes:
    // reparsing the output yields the same AST everywhere but destinations.
    it('only destinations change, AST level: image inside a GFM table', async () => {
        const source = '| image |\n| - |\n| ![](/files/abc123) |';
        const parse = (value: string) =>
            fromMarkdown(value, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
        const serialize = (tree: ReturnType<typeof parse>) =>
            toMarkdown(tree, { extensions: [gfmToMarkdown()] });
        const stripPositions = (tree: ReturnType<typeof parse>) =>
            JSON.parse(
                JSON.stringify(tree, (key, value) => (key === 'position' ? undefined : value))
            );

        const baseline = serialize(parse(source));
        const tree = parse(source);
        await rewriteTreeRefs(tree, resolve);
        const output = serialize(tree);

        expect(output).toContain('![](https://docs.example.com/resolved/files/abc123)');
        expect(stripPositions(parse(output.replaceAll(PREFIX, '')))).toEqual(
            stripPositions(parse(baseline))
        );
    });
});
