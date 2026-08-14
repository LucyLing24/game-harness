// MarkdownBody
//
// Renders arbitrary agent- or judge-emitted text as GitHub-flavoured
// Markdown. Kept in one place so every surface that shows model output
// (ChatPanel, StepModal, JudgePanel, StepBoard) renders it the same
// way — no `**bold**` bleed-through, no raw `1.  a\n2.  b` numeric
// bullets, no naked URLs.
//
// The compact variant tightens paragraph / list margins so the block
// fits inside small side panels (evaluation cards, task detail rows).

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface Props {
  text: string;
  // Denser spacing for small cards. Defaults to false.
  compact?: boolean;
  // Overrides body text colour. Defaults to `var(--ink)` for readable
  // agent replies; the compact judge-note surfaces want muted ink.
  color?: string;
}

export function MarkdownBody({ text, compact = false, color }: Props) {
  const pMargin = compact ? '2px 0' : '4px 0';
  const listMargin = compact ? '2px 0' : '4px 0';
  const listPad = compact ? 16 : 20;
  const codePad = compact ? '4px 6px' : '6px 8px';
  return (
    <div
      className="chat-md"
      style={{
        color: color ?? 'var(--ink)',
        // Long words / URLs must not overflow the parent card.
        overflowWrap: 'anywhere',
        wordBreak: 'break-word',
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => (
            <p style={{ margin: pMargin, lineHeight: 1.5 }}>{children}</p>
          ),
          ul: ({ children }) => (
            <ul style={{ margin: listMargin, paddingLeft: listPad }}>
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol style={{ margin: listMargin, paddingLeft: listPad }}>
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li style={{ margin: '2px 0' }}>{children}</li>
          ),
          h1: ({ children }) => <h1 style={heading(15)}>{children}</h1>,
          h2: ({ children }) => <h2 style={heading(14)}>{children}</h2>,
          h3: ({ children }) => <h3 style={heading(13)}>{children}</h3>,
          strong: ({ children }) => (
            <strong style={{ fontWeight: 700 }}>{children}</strong>
          ),
          em: ({ children }) => (
            <em style={{ fontStyle: 'italic' }}>{children}</em>
          ),
          hr: () => (
            <hr
              style={{
                border: 'none',
                borderTop: '1px dashed var(--border)',
                margin: '6px 0',
              }}
            />
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              style={{ color: 'var(--accent)', textDecoration: 'underline' }}
            >
              {children}
            </a>
          ),
          code: ({ children, className }) => {
            const isBlock = /language-/.test(className ?? '');
            if (isBlock) {
              return (
                <pre
                  style={{
                    background: '#f6f2e6',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: codePad,
                    fontSize: 12,
                    overflow: 'auto',
                    margin: '4px 0',
                  }}
                >
                  <code>{children}</code>
                </pre>
              );
            }
            return (
              <code
                style={{
                  background: '#f6f2e6',
                  padding: '1px 4px',
                  borderRadius: 4,
                  fontSize: 12,
                }}
              >
                {children}
              </code>
            );
          },
          blockquote: ({ children }) => (
            <blockquote
              style={{
                margin: '4px 0',
                borderLeft: '3px solid var(--border)',
                paddingLeft: 8,
                color: 'var(--ink-soft)',
              }}
            >
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <table
              style={{
                borderCollapse: 'collapse',
                margin: '4px 0',
                fontSize: 12,
              }}
            >
              {children}
            </table>
          ),
          th: ({ children }) => (
            <th
              style={{
                border: '1px solid var(--border)',
                padding: '2px 6px',
                background: '#f6f2e6',
                textAlign: 'left',
              }}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td
              style={{
                border: '1px solid var(--border)',
                padding: '2px 6px',
              }}
            >
              {children}
            </td>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function heading(fontSize: number): React.CSSProperties {
  return {
    fontSize,
    fontWeight: 700,
    margin: '6px 0 3px',
    color: 'var(--ink)',
  };
}
