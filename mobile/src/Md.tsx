// Replies as the computer shows them: GitHub-flavoured Markdown (tables, strikethrough, task lists), line breaks
// as written, CJK-friendly emphasis, and TeX maths (the app's own normalising and KaTeX settings).
import 'katex/dist/katex.min.css';
import '../../app/src/renderer/math.css';
import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough';
import remarkGfm from 'remark-gfm';
import { mathRehypePlugins, mathRemarkPlugins, normalizeMathMarkdown } from '../../app/src/renderer/math';

const remarkPlugins = [...mathRemarkPlugins, remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough, remarkBreaks];

const components: Components = {
  // Wide things scroll sideways instead of widening the page.
  table: ({ node: _n, ...p }) => (
    <div className="md-scroll">
      <table {...p} />
    </div>
  ),
  a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" />,
};

export const Md = memo(function Md({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={mathRehypePlugins} components={components}>
      {normalizeMathMarkdown(text)}
    </ReactMarkdown>
  );
});
