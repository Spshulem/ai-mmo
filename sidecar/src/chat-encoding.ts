// Exact UTF-8-as-Windows-1252 punctuation corruption. Never reinterpret an
// entire string: that would damage valid accented names and localized text.
const repairs:ReadonlyArray<readonly [string,string]>=[
 ['\u00e2\u20ac\u2122',"'"],['\u00e2\u20ac\u02dc',"'"],
 ['\u00e2\u20ac\u0153','"'],['\u00e2\u20ac\u009d','"'],
 ['\u00e2\u20ac\u201c','-'],['\u00e2\u20ac\u201d','-'],
 ['\u00e2\u20ac\u00a6','...'],['\u00c2\u00a0',' '],
 // Latin-1 variants of the same broken apostrophe/quotes/dashes.
 ['\u00e2\u0080\u0099',"'"],['\u00e2\u0080\u0098',"'"],
 ['\u00e2\u0080\u009c','"'],['\u00e2\u0080\u009d','"'],
 ['\u00e2\u0080\u0093','-'],['\u00e2\u0080\u0094','-'],
 ['\u00e2\u0080\u00a6','...'],
];
export function repairChatPunctuation(value:string):string {
 for(const [broken,replacement] of repairs)value=value.split(broken).join(replacement);
 return value;
}
