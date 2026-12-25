// A theme logo may be an SVG, and an SVG opened as a page runs what it contains. Pure — no DB.
import { describe, expect, it } from 'vitest';
import { svgUploadProblem } from '../domain/svgSafety';

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (inner: string, attrs = '') => Buffer.from(`<svg ${NS} ${attrs}>${inner}</svg>`);

describe('svgUploadProblem', () => {
  it.each([
    ['an empty drawing', svg('')],
    ['shapes, gradients and inline styles', svg('<defs><linearGradient id="a"><stop offset="0"/></linearGradient><style>.c{fill:url(#a)}</style></defs><path class="c" d="M0 0h1"/><use xlink:href="#a"/>')],
    ['an XML declaration, a comment and a public DOCTYPE', Buffer.from(`\ufeff<?xml version="1.0" encoding="UTF-8"?><!-- Made on a Mac --><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg ${NS}><title>Só i força</title></svg>`)],
    ['editor metadata', svg('<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata>', 'xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1.3"')],
    ['an embedded bitmap', svg('<image xlink:href="data:image/png;base64,iVBORw0KGgo="/>')],
    ['an embedded font', svg('<style>@font-face{src:url(data:application/font-woff;base64,AAAA)}</style>')],
    ['a prefixed root', Buffer.from('<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:g/></svg:svg>')],
    ['words that only look like code', svg('<text>Gym on = off, description</text><g id="monkey" data-position="1"/>')],
  ])('accepts %s', (_name, bytes) => {
    expect(svgUploadProblem(bytes)).toBeNull();
  });

  it.each([
    ['a script', svg('<script>alert(1)</script>')],
    ['a script in capitals', svg('<SCRIPT href="x.js"/>')],
    ['a script under another prefix', svg('<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>')],
    ['an event attribute', svg('', 'onload="alert(1)"')],
    ['an event attribute on its own line', svg('<g\nonclick = "alert(1)"/>')],
    ['an event attribute right after a value', svg('<g id="a"onclick="alert(1)"/>')],
    ['embedded HTML', svg('<foreignObject><p/></foreignObject>')],
    ['HTML by namespace', svg('<h:img xmlns:h="http://www.w3.org/1999/xhtml" src="x"/>')],
    ['HTML by an encoded namespace', svg('<h:p xmlns:h="http://www.w3.org/&#x31;999/xhtml"/>')],
    ['a javascript link', svg('<a xlink:href="javascript:alert(1)"><path/></a>')],
    ['an encoded javascript link', svg('<a href="&#106;ava&#x0A;script:alert(1)"><path/></a>')],
    ['a javascript link set by an animation', svg('<a><set attributeName="href" to="java\tscript:alert(1)"/></a>')],
    ['an HTML data link', svg('<a href="data:text/html,x"><path/></a>')],
    ['an entity declaration', Buffer.from(`<!DOCTYPE svg [<!ENTITY x "&#60;script>">]><svg ${NS}>&x;</svg>`)],
    ['an attribute given by the DOCTYPE', Buffer.from(`<!DOCTYPE svg [<!ATTLIST svg onload CDATA "alert(1)">]><svg ${NS}/>`)],
    ['an event attribute after a quote left open in a comment', svg('<!-- <g a=" --><g onclick="alert(1)" id="b"/>')],
    ['an event attribute after a quote left open in CDATA', svg("<style><![CDATA[ <g a=' ]]></style><g onclick='alert(1)' id='b'/>")],
    ['a stylesheet instruction', Buffer.from(`<?xml-stylesheet href="x.xsl"?><svg ${NS}/>`)],
  ])('refuses %s', (_name, bytes) => {
    expect(svgUploadProblem(bytes)).toBe('active_content');
  });

  it.each([
    ['another file', Buffer.from('<html><body>hi</body></html>')],
    ['bytes that are not UTF-8', Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0x3e])],
    ['UTF-16, which hides everything from a UTF-8 reader', Buffer.from(`<svg ${NS}><script/></svg>`, 'utf16le')],
    ['another declared encoding', Buffer.from(`<?xml version="1.0" encoding="UTF-7"?><svg ${NS}/>`)],
  ])('does not read %s as an SVG', (_name, bytes) => {
    expect(svgUploadProblem(bytes)).toBe('not_svg');
  });
});
