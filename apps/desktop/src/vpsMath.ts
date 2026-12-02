import type MarkdownIt from "markdown-it";
import texmath from "markdown-it-texmath";

export function enableMath(parser: InstanceType<typeof MarkdownIt>) {
  return parser.use(texmath, {
    delimiters: ["brackets", "dollars"],
    katexOptions: {
      output: "mathml",
      trust: false,
      throwOnError: false,
      maxExpand: 300,
      maxSize: 20,
    },
  });
}
