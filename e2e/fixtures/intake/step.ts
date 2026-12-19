// Synthetic product structure only. No geometry or tessellation.
export const step = (assembly: boolean) => `ISO-10303-21;
HEADER;FILE_DESCRIPTION(('Synthetic'),'2;1');ENDSEC;
DATA;
#1=PRODUCT('root','Synthetic root','',());
#2=PRODUCT_DEFINITION_FORMATION('','',#1);
#3=PRODUCT_DEFINITION('design','',#2,#99);
${assembly ? `#4=PRODUCT('child','Synthetic child','',());
#5=PRODUCT_DEFINITION_FORMATION('','',#4);
#6=PRODUCT_DEFINITION('design','',#5,#99);
#7=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','','',#3,#6,$);` : ""}
ENDSEC;END-ISO-10303-21;`;
