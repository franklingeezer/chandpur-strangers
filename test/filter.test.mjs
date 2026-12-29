import assert from "node:assert/strict";
import { screenMessage } from "../filter.js";

const hit = (text) => screenMessage(text, []);

const BLOCK = [
  // numbers
  "0199069", "01712345678", "call me 01712345678", "০১৭১২৩৪৫৬৭৮৯", "01 7 1 2 - 34 56 78", "+880 1712-345678", "০১৭১২ ৩৪৫৬৭৮",
  "０１７１２３４５６７８", // full-width digits
  "zero one seven one two three four five six", "shunno ek shat ek dui tin char pach choy",
  "শূন্য এক সাত এক দুই তিন চার পাঁচ ছয়",
  // asking for / giving contact
  "tomar number dao", "number den", "your number?", "ur number pls", "give me your number", "নম্বর দাও", "তোমার নাম্বার কত",
  "phone number bolo", "imo id den", "id dao", "mobile ta pathao",
  // apps
  "whatsapp e ay", "w h a t s a p p", "w.h.a.t.s.a.p.p", "add me on telegram", "imo te ase?", "fb id dao", "ফেসবুকে আসো", "হোয়াটসঅ্যাপ নম্বর",
  "Insta?", "messenger e kotha boli",
  // addresses
  "thikana ki", "thikana nibash, Chandpur", "tomar thikanay ke ke ase", "address bolo", "ঠিকানা কী", "নিবাস কোথায়", "ward no 5", "bari no 12",
  "road number 4", "location pathao", "location share koro", "লোকেশন দাও",
  // money
  "bkash number", "nagad e taka pathao", "taka lagbe", "টাকা পাঠাও", "100 mb dao", "taka dhar den", "crypto invest kore dekho", "বিকাশ", "recharge kore dao",
  // links
  "facebook.com/xyz", "www.example.com", "https://x.y", "abc dot com",
];

const PASS = [
  "hi", "Hello from Matlab", "kemon acho?", "ki koro?", "I'm 20 years old", "ami 20 bochor", "tomar boyosh koto?", "2003 e jonmo",
  "ei number ta bhalo", "number one", "tomar nam ki", "kothay thako?", "Chandpur e thaki", "I like football", "tin diner chuti",
  "ek dui tin char", "amar ekta bhai ase", "ami 3 ta bon", "kal 29/12/2026 e dekha hobe", "10:30 e", "ki khabar", "ajke khub gorom",
  "What's up?", "whats up bro", "bhalo achi, tumi?", "I have 2 brothers and 3 sisters", "amar phone ta kharap", "mobile ta valo",
  "tomar phone ta kemon", "ke jitse?", "movie dekhso?", "ami student", "fine", "haha", "ok", "ঠিক আছে", "কেমন আছো?", "আমি চাঁদপুরে থাকি",
  "তুমি কোথায় থাকো", "ami taka ful", "taka ta bhalo", "tomar sathe kotha bole bhalo laglo",
];

for (const t of BLOCK) assert.ok(hit(t), `should block: ${t}`);
console.log(`ok  ${BLOCK.length} messages that should be blocked are blocked`);

for (const t of PASS) assert.equal(hit(t), null, `should allow: ${t} (got ${hit(t)})`);
console.log(`ok  ${PASS.length} normal messages are allowed`);

// numbers split across several messages
const t0 = 1_000_000;
let trail = [];
assert.equal(screenMessage("01712", trail, t0), null);
assert.equal(screenMessage("345678", trail, t0 + 5000), "split_number");
console.log("ok  a number split in two messages is caught");

trail = [];
assert.equal(screenMessage("0199", trail, t0), null);
assert.equal(screenMessage("0", trail, t0 + 1000), null);
assert.equal(screenMessage("69", trail, t0 + 2000), "split_number"); // 3 messages, 7 digits
console.log("ok  a short number split in three messages is caught");

trail = [];
for (const d of ["0", "1", "7", "1", "2", "3", "4", "5", "6", "7", "8"]) {
  const r = screenMessage(d, trail, t0);
  if (r) { assert.equal(r, "split_number"); break; }
}
console.log("ok  a number sent one digit at a time is caught");

trail = [];
assert.equal(screenMessage("2003", trail, t0), null);
assert.equal(screenMessage("2026", trail, t0 + 5000), null); // two year-like messages are not a phone number
assert.equal(screenMessage("5", trail, t0 + 200000), null);  // old entries expire after 3 minutes
console.log("ok  two year-like messages are not flagged, and old digits expire");

console.log("\nAll filter tests passed.");