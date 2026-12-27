import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const url = "http://127.0.0.1:4455/session/" + process.env.SESSION;
async function wd(path, body) {
  const response = await fetch(url + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw Error(value.message);
  return value;
}
const js = (script) => wd("/execute/sync", { script, args: [] });
const click = async (text) => {
  const ok = await js(
    `const el=[...document.querySelectorAll('a,button')].find(b=>b.offsetWidth&& !b.disabled && (b.innerText.trim().toLowerCase()===${JSON.stringify(text.toLowerCase())}||b.getAttribute('aria-label')===${JSON.stringify(text)}));el?.click();return !!el`,
  );
  if (!ok)
    throw Error(
      text +
        " missing: " +
        (await js("return document.body.innerText")).slice(-550),
    );
  await sleep(500);
};
const snap = async (name) => {
  await sleep(450);
  const info = await js(
    "return [innerWidth,document.documentElement.scrollWidth,document.body.innerText.slice(0,115),document.querySelectorAll('.leaflet-tile-loaded').length]",
  );
  console.log(name, info);
  writeFileSync(
    "frontend/.browsers/" + name + ".png",
    Buffer.from(await wd("/screenshot"), "base64"),
  );
};
const width = async (width) => {
  await wd("/window/rect", { width: Math.max(450, width), height: 960 });
  await js(
    `document.documentElement.style.width='${width < 450 ? width + "px" : "auto"}'`,
  );
};
for (const step of process.argv.slice(2)) {
  if (step === "start") {
    await wd("/url", { url: "http://127.0.0.1:5173/" });
    await sleep(1500);
  } else if (step.startsWith("!")) console.log(await js(step.slice(1)));
  else if (step.startsWith("@")) await snap(step.slice(1));
  else if (step.startsWith("#")) await sleep(+step.slice(1));
  else if (step.startsWith("w:")) await width(+step.slice(2));
  else await click(step);
}
