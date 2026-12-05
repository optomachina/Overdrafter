import { describe, expect, it } from "vitest";

import { parseXml, walkXml, XmlParseError } from "./mini-xml.js";

describe("parseXml", () => {
  it("reads elements, attributes, text, CDATA and strips prefixes and namespace declarations", () => {
    const root = parseXml(
      `\ufeff<?xml version="1.0"?>\n<a:root xmlns:a="urn:x" id='1'><!-- c --><child n="2 &amp; 3">t&lt;x&#65;&#x42;<![CDATA[<raw>]]></child><empty/></a:root>`,
    );
    expect(root.name).toBe("root");
    expect(root.attributes).toEqual({ id: "1" });
    expect(root.children.map((child) => child.name)).toEqual(["child", "empty"]);
    expect(root.children[0]!.attributes).toEqual({ n: "2 & 3" });
    expect(root.children[0]!.text).toBe("t<xAB<raw>");
    expect([...walkXml(root)].map((element) => element.name)).toEqual(["root", "child", "empty"]);
  });

  it("rejects DOCTYPE and ENTITY declarations instead of expanding them", () => {
    expect(() => parseXml('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')).toThrow(XmlParseError);
  });

  it("leaves unknown entities as written and refuses control-character references", () => {
    expect(parseXml("<a>&foo; &#1;</a>").text).toBe("&foo; &#1;");
  });

  it("rejects malformed documents", () => {
    for (const bad of ["", "<a>", "<a></b>", "<a b=1/>", "<a/><b/>", "text<a/>", "<a b='<'/>", "<a><!-- x </a>"]) {
      expect(() => parseXml(bad), bad).toThrow(XmlParseError);
    }
  });

  it("enforces depth and element limits", () => {
    expect(() => parseXml("<a><b><c></c></b></a>", { maxDepth: 2 })).toThrow(/nested too deeply/);
    expect(() => parseXml("<a><b/><b/><b/></a>", { maxNodes: 3 })).toThrow(/Too many elements/);
  });
});
