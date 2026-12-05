/** Synthetic fixtures shared by worker and browser lexer tests. */
export const HEADER_LITERALS =
      "/* ENDSEC; DATA; #7=PRODUCT('fake','fake','',()); ENDSEC; */\n" +
      "FILE_DESCRIPTION(('it''s ENDSEC; DATA; #8=PRODUCT(''x'',''x'','''',()); ENDSEC;'),'2;1');\n" +
      "FILE_SCHEMA(('AP214 ''ENDSEC;'''));";
export const RESOURCE_SECTIONS = "ANCHOR;\n<https://example.com/*not-a-comment> = #1;\n<a'b\"c;ENDSEC;> = #1;\nENDSEC;\nREFERENCE;\n#100 = <http://x/*y*/z#ENDSEC;>;\nENDSEC;\n";
