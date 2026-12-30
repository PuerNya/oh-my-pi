const LANGUAGE_TABLE = `
af:afrikaans am:amharic ar:arabic as:assamese az:azerbaijani ba:bashkir be:belarusian bg:bulgarian bn:bengali|bangla bo:tibetan br:breton bs:bosnian
ca:catalan cs:czech|ces cy:welsh|cym da:danish de:german|deu|ger|deutsch el:greek|ell en:english|eng es:spanish|spa|castilian et:estonian
eu:basque|eus fa:persian|fas|farsi fi:finnish fo:faroese fr:french|fra|fre gl:galician gu:gujarati ha:hausa haw:hawaiian he:hebrew|heb
hi:hindi hr:croatian ht:haitian creole|haitian hu:hungarian hy:armenian id:indonesian|bahasa is:icelandic it:italian ja:japanese|jpn
jw:javanese ka:georgian kk:kazakh km:khmer|cambodian kn:kannada ko:korean|kor la:latin lb:luxembourgish ln:lingala lo:lao lt:lithuanian lv:latvian
mg:malagasy mi:maori mk:macedonian ml:malayalam mn:mongolian mr:marathi ms:malay|msa mt:maltese my:burmese ne:nepali nl:dutch|nld|dut|flemish
nn:norwegian nynorsk|nynorsk|nno no:norwegian|nor|norwegian bokmal|bokmal|nob|nb oc:occitan pa:punjabi|panjabi pl:polish ps:pashto
pt:portuguese|por|brazilian portuguese ro:romanian ru:russian|rus sa:sanskrit sd:sindhi si:sinhala|sinhalese sk:slovak|slk sl:slovenian|slv
sn:shona so:somali sq:albanian sr:serbian su:sundanese sv:swedish sw:swahili|swa|kiswahili ta:tamil te:telugu tg:tajik th:thai
tk:turkmen tl:tagalog|filipino tr:turkish tt:tatar uk:ukrainian ur:urdu uz:uzbek vi:vietnamese|vie yi:yiddish yo:yoruba
zh:chinese|zho|chi|mandarin|chinese mandarin|cmn|mandarin chinese
`.trim();

const byName = new Map<string, string>();
const byCode = new Map<string, string>();
for (const spec of LANGUAGE_TABLE.split(/\s+/)) {
	const [code, names] = spec.split(":");
	if (!code || !names) continue;
	const [name, ...aliases] = names.split("|");
	const canonical = name ?? code;
	byCode.set(code, canonical);
	byName.set(code, code);
	byName.set(canonical, code);
	for (const alias of aliases) byName.set(alias, code);
}

/** Canonical English names and aliases used to resolve language requests, keyed in lower case. */
export const LANGUAGE_BY_NAME: ReadonlyMap<string, string> = byName;
export const LANGUAGE_NAME_BY_CODE: ReadonlyMap<string, string> = byCode;
