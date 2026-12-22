import { copyFile, mkdir, readdir } from "node:fs/promises";
import { URL } from "node:url";

const root = new URL("./", import.meta.url);
const output = new URL("dist/", root);
const outputImages = new URL("images/", output);
const screenshots = new URL("../docs/screenshots/", root);
const siteFiles = ["index.html", "styles.css", "gallery.js", "mark.png"];
const imageFiles = [
  "overview-light.png",
  "overview-dark.png",
  "mobile-overview.png",
  "purchase-detail.png",
  "stock.png",
  "sales.png",
  "integration.png",
];

await mkdir(outputImages, { recursive: true });

for (const [directory, files] of [
  [output, [...siteFiles, "images"]],
  [outputImages, imageFiles],
]) {
  const entries = await readdir(directory, { withFileTypes: true });
  const unexpected = entries.find(
    (entry) =>
      !files.includes(entry.name) ||
      (entry.name === "images" ? !entry.isDirectory() : !entry.isFile()),
  );
  if (unexpected) {
    throw new Error(
      `Unexpected entry in publish output: ${unexpected.name}. Use a fresh checkout.`,
    );
  }
}

for (const name of siteFiles) {
  await copyFile(new URL(name, root), new URL(name, output));
}
for (const name of imageFiles) {
  await copyFile(new URL(name, screenshots), new URL(name, outputImages));
}
