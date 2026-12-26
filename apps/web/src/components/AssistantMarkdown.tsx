import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('#')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed.toString() : '';
  } catch {
    return '';
  }
}

const markdownComponents: Components = {
  p: ({ children }) => (
    <p className="my-1.5 first:mt-0 last:mb-0 leading-relaxed">{children}</p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-stone-900">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  ul: ({ children }) => (
    <ul className="my-1.5 first:mt-0 last:mb-0 list-disc pl-5 space-y-1">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-1.5 first:mt-0 last:mb-0 list-decimal pl-5 space-y-1">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  h1: ({ children }) => (
    <h1 className="mt-2 mb-1 first:mt-0 text-[15px] font-semibold text-stone-900">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-2 mb-1 first:mt-0 text-sm font-semibold text-stone-900">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-2 mb-1 first:mt-0 text-sm font-semibold text-stone-900">
      {children}
    </h3>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-1.5 first:mt-0 last:mb-0 border-l-2 border-stone-300 pl-3 text-stone-600">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-2 border-stone-200" />,
  a: ({ href, children }) => {
    const safeHref = typeof href === 'string' ? sanitizeMarkdownUrl(href) : '';
    if (!safeHref) {
      return <span className="text-stone-700">{children}</span>;
    }
    const isExternal = safeHref.startsWith('http://') || safeHref.startsWith('https://');
    return (
      <a
        href={safeHref}
        {...(isExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        className="text-orange-700 underline underline-offset-2 hover:text-orange-800 break-words"
      >
        {children}
      </a>
    );
  },
  pre: ({ children }) => (
    <pre className="my-2 first:mt-0 last:mb-0 overflow-x-auto rounded-lg bg-stone-100 p-2.5 text-xs text-stone-800">
      {children}
    </pre>
  ),
  code: ({ className, children }) => {
    const isBlock = typeof className === 'string' && className.includes('language-');
    if (isBlock) {
      return <code className="font-mono text-xs">{children}</code>;
    }
    return (
      <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-xs text-stone-800">
        {children}
      </code>
    );
  },
  table: ({ children }) => (
    <div className="my-2 first:mt-0 last:mb-0 overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-stone-100/80 text-stone-900">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="border border-stone-200 px-2.5 py-1.5 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-stone-200 px-2.5 py-1.5 text-stone-700">
      {children}
    </td>
  ),
};

interface AssistantMarkdownProps {
  content: string;
}

export function AssistantMarkdown({ content }: AssistantMarkdownProps) {
  return (
    <div className="min-w-0 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => sanitizeMarkdownUrl(url)}
        components={markdownComponents}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
