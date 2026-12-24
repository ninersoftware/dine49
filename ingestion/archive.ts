import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { fromCapture, halls, mealKey } from "./menu.ts";

// Never send requests from an archive or persist its headers, cookies or URLs.
const entry = z.object({
  request: z.object({ method: z.literal("GET"), url: z.string() }),
  response: z.object({
    status: z.literal(200),
    content: z.object({ text: z.string().optional(), encoding: z.string().optional() }),
  }),
});

export function importArchive(input: unknown) {
  const { log } = z.object({ log: z.object({ entries: z.array(z.unknown()) }) }).parse(input);
  const menus = new Map<string, ReturnType<typeof fromCapture>>();
  const conflicts = new Set<string>();
  const errors: string[] = [];
  for (const [index, raw] of log.entries.entries()) {
    const result = entry.safeParse(raw);
    if (!result.success) continue;
    const { request, response } = result.data;
    if (!URL.canParse(request.url)) continue;
    const url = new URL(request.url);
    const path = /^\/locations\/([^/]+)\/(periods|menu)\/?$/.exec(url.pathname);
    if (url.origin !== "https://apiv4.dineoncampus.com" || !path ||
        !Object.values(halls).some(id => id === path[1])) continue;
    try {
      const { text, encoding } = response.content;
      if (!text) throw new Error("Response body missing. Reload the menu before exporting.");
      const data = JSON.parse(encoding === "base64" ? Buffer.from(text, "base64").toString("utf8") : text);
      if (path[2] === "periods" && !data?.menu) continue;
      const menu = fromCapture(data);
      if (menu.locationId !== path[1] || menu.date !== url.searchParams.get("date") ||
          (path[2] === "menu" && menu.period.id !== url.searchParams.get("period"))) {
        throw new Error("URL and menu disagree.");
      }
      const key = [menu.date, menu.hall, mealKey(menu.period)].join("/");
      if (conflicts.has(key)) continue;
      const previous = menus.get(key);
      if (previous && !isDeepStrictEqual(previous.period.categories, menu.period.categories)) {
        conflicts.add(key);
        menus.delete(key);
        throw new Error("Conflicting copies of " + key + ". Skipped both.");
      }
      menus.set(key, menu);
    } catch (error) {
      const reason = error instanceof SyntaxError ? "Invalid JSON body." :
        error instanceof z.ZodError ? "Invalid menu field: " + error.issues[0].path.join(".") :
        error instanceof Error ? error.message : "Invalid response.";
      errors.push(`Entry ${index + 1}: ${reason}`);
    }
  }
  return { menus: [...menus.values()], errors };
}
