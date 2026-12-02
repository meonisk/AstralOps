declare module "markdown-it-texmath" {
  import type MarkdownIt from "markdown-it";
  import type { KatexOptions } from "katex";
  export default function texmath(parser: InstanceType<typeof MarkdownIt>, options: {
    delimiters: string[];
    katexOptions: KatexOptions;
  }): void;
}
