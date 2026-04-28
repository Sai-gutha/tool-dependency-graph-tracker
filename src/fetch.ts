import "dotenv/config";
import { Composio } from "@composio/core";
import { writeFile, mkdir } from "fs/promises";

const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });

async function fetchToolkit(toolkit: string) {
  console.log(`Fetching ${toolkit} tools...`);
  const tools = await composio.tools.getRawComposioTools({
    toolkits: [toolkit],
    limit: 1000,
  });
  console.log(`  → ${tools.length} tools`);
  return tools;
}

await mkdir("data", { recursive: true });

const [googlesuper, github] = await Promise.all([
  fetchToolkit("googlesuper"),
  fetchToolkit("github"),
]);

await Promise.all([
  writeFile("data/googlesuper_tools.json", JSON.stringify(googlesuper, null, 2)),
  writeFile("data/github_tools.json", JSON.stringify(github, null, 2)),
]);

console.log("Saved to data/googlesuper_tools.json and data/github_tools.json");
