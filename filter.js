// Screens the first messages of a chat for contact details, addresses, app IDs and money requests.
// Works on English, Bangla and Banglish (Bangla written in Latin letters). No message text is ever stored or logged here.

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const n = (s) => s.normalize("NFKC").toLowerCase();
const set = (...list) => new Set(list.map(n));

// ---- word lists (edit these to tune the filter) ----
const DIGIT_WORDS = set(
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "shunno", "sunno", "shuno", "ek", "dui", "tin", "char", "panch", "pach", "choy", "chhoy", "shat", "sat", "aat", "noy",
  "শূন্য", "এক", "দুই", "তিন", "চার", "পাঁচ", "ছয়", "সাত", "আট", "নয়"
);

const APP_WORDS = set(
  "whatsapp", "whatsap", "watsapp", "whatapp", "telegram", "imo", "messenger", "massenger", "fb", "insta", "instagram",
  "snapchat", "viber", "discord", "skype", "wechat", "botim",
  "হোয়াটসঅ্যাপ", "হোয়াটসএপ", "হোয়াটসঅ্যাপে", "ইমো", "টেলিগ্রাম", "মেসেঞ্জার", "ফেসবুক", "ফেইসবুক", "ইনস্টাগ্রাম", "স্ন্যাপচ্যাট", "ডিসকর্ড"
);
const APP_SQUISHED = /(whatsapp|whatsap|watsapp|telegram|instagram|facebook|messenger|snapchat)/;

const CONTACT_NOUNS = set(
  "number", "numbar", "nambar", "nomber", "nombor", "noumber", "numbr", "nmbr", "num", "mobile", "mobil", "mob",
  "phone", "fon", "contact", "id",
  "নম্বর", "নাম্বার", "নাম্বর", "ফোন", "মোবাইল", "কন্টাক্ট", "আইডি"
);
const NUMBER_NOUNS = set("number", "numbar", "nambar", "nomber", "nombor", "noumber", "নম্বর", "নাম্বার", "নাম্বর");
const PRONOUNS = set("your", "ur", "yur", "tomar", "tmr", "tomr", "apnar", "tor", "তোমার", "আপনার", "তোর");
const LOCATION_NOUNS = set("location", "lokation", "loc", "লোকেশন");

const ASK_VERBS = set(
  "dao", "dau", "daw", "den", "dis", "dibi", "diba", "dibo", "dite", "dile", "de", "deo", "dio", "chai", "lagbe",
  "pathao", "pathan", "pathas", "pathaben", "pathiye", "send", "share", "give", "drop", "bol", "bolo", "bolen", "bolun", "bolba",
  "দাও", "দাওনা", "দিন", "দেন", "দিস", "দিবি", "দিবা", "দিবেন", "দিতে", "দে", "চাই", "লাগবে", "পাঠাও", "পাঠান", "পাঠাস", "বলো", "বলেন"
);

const ADDRESS_STEMS = ["thikan", "nibas", "address", "addres", "adress", "ঠিকানা", "নিবাস", "বাসস্থান"].map(n);
const ADDRESS_PARTS = set("ward", "road", "house", "holding", "bari", "flat", "basa", "ওয়ার্ড", "রোড", "বাড়ি", "বাসা", "হোল্ডিং", "ফ্ল্যাট");
const ADDRESS_NO = set("no", "nong", "number", "numbar", "nambar", "নং", "নম্বর", "নাম্বার");

const MONEY_WORDS = set(
  "bkash", "bikash", "bkas", "nagad", "rocket", "upay", "paypal", "crypto", "usdt", "bitcoin",
  "invest", "investment", "investing", "recharge", "flexiload", "flexi",
  "বিকাশ", "নগদ", "রকেট", "ক্রিপ্টো", "ইনভেস্ট", "রিচার্জ", "ফ্লেক্সিলোড"
);
const MONEY_NOUNS = set("taka", "tk", "money", "cash", "mb", "load", "টাকা", "ট্যাকা", "লোড");
const MONEY_VERBS = new Set([...ASK_VERBS, ...set("dhar", "loan", "ধার", "লোন")]);

const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|xyz|me|io|bd|link|info|co)\b|\bt\.me\b|\bwa\.me\b|\bdot\s*(com|net|org|bd|xyz)\b)/;

// ---- helpers ----
export function normalize(text) {
  return n(text)
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "") // zero-width characters and soft hyphens
    .replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

// Bangla attaches endings to words (ফেসবুক + ে = "on Facebook"), so also try the word with one common ending removed.
const ENDINGS = ["গুলো", "টার", "টির", "ের", "তে", "কে", "টা", "টি", "ে", "র", "ও"].map(n);
function hasWord(wordSet, token) {
  if (wordSet.has(token)) return true;
  for (const e of ENDINGS) {
    if (token.length > e.length + 1 && token.endsWith(e) && wordSet.has(token.slice(0, -e.length))) return true;
  }
  return false;
}

const near = (tokens, i, words, span = 3) => {
  for (let j = Math.max(0, i - span); j <= Math.min(tokens.length - 1, i + span); j++) {
    if (j !== i && words.has(tokens[j])) return true;
  }
  return false;
};

function longestDigitWordRun(tokens) {
  let best = 0, run = 0;
  for (const t of tokens) { run = DIGIT_WORDS.has(t) ? run + 1 : 0; if (run > best) best = run; }
  return best;
}

// Returns a reason string if this single message should be blocked, otherwise null.
function singleMessageHit(s) {
  if (URL_RE.test(s)) return "link";

  // phone-like numbers: 7+ digits, allowing spaces, dashes, dots, brackets between them
  const noDates = s.replace(/\b\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b/g, " ").replace(/\b\d{1,2}:\d{2}\b/g, " ");
  for (const run of noDates.match(/\d[\d\s\-().+_*·•,/]*/g) || []) {
    if (run.replace(/\D/g, "").length >= 7) return "number";
  }

  const tokens = s.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

  if (longestDigitWordRun(tokens) >= 7) return "number"; // "zero one seven ..." / "shunno ek shat ..."

  if (tokens.some((t) => hasWord(APP_WORDS, t)) || APP_SQUISHED.test(s.replace(/[^a-z]+/g, ""))) return "app";

  if (tokens.some((t) => ADDRESS_STEMS.some((stem) => t.startsWith(stem)))) return "address";
  for (let i = 0; i < tokens.length - 1; i++) {
    if (ADDRESS_PARTS.has(tokens[i]) && ADDRESS_NO.has(tokens[i + 1])) return "address";
  }

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (hasWord(CONTACT_NOUNS, t) && near(tokens, i, ASK_VERBS)) return "contact";
    if (hasWord(LOCATION_NOUNS, t) && near(tokens, i, ASK_VERBS)) return "address";
    if (hasWord(NUMBER_NOUNS, t) && (PRONOUNS.has(tokens[i - 1]) || PRONOUNS.has(tokens[i - 2]))) return "contact"; // "your number"
    if (hasWord(MONEY_WORDS, t)) return "money";
    if (hasWord(MONEY_NOUNS, t) && near(tokens, i, MONEY_VERBS)) return "money";
  }
  return null;
}

const TRAIL_MS = 3 * 60 * 1000;

// Screens one message. `trail` is a per-user array that remembers mostly-digit messages,
// so a number split over several messages ("0171", "234", "5678") is still caught.
export function screenMessage(text, trail, now = Date.now()) {
  const s = normalize(text);
  const hit = singleMessageHit(s);
  if (hit) return hit;

  const digits = s.replace(/\D/g, "").length;
  const visible = s.replace(/\s/g, "").length;
  if (digits >= 1 && visible > 0 && digits / visible >= 0.7) {
    while (trail.length && now - trail[0].t > TRAIL_MS) trail.shift();
    trail.push({ t: now, d: digits });
    if (trail.length > 12) trail.shift();
    const total = trail.reduce((sum, x) => sum + x.d, 0);
    if (total >= 9 || (trail.length >= 3 && total >= 7)) { trail.length = 0; return "split_number"; }
  }
  return null;
}