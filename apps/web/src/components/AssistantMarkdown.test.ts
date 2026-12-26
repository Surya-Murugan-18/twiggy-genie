import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssistantMarkdown, sanitizeMarkdownUrl } from './AssistantMarkdown';
import { ChatView } from './ChatView';

describe('AssistantMarkdown', () => {
  it('renders Sweet Corner 85 restaurant details without visible asterisks', () => {
    const content = [
      'Here is a great option:',
      '',
      '**Sweet Corner 85**',
      '- **Cuisine:** Desserts',
      '- **Rating:** 4.4 / 5',
      '- **ETA:** 28 min',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(AssistantMarkdown, { content }));

    expect(html).not.toContain('**');
    expect(html).toContain('<strong');
    expect(html).toContain('Sweet Corner 85</strong>');
    expect(html).toContain('Cuisine:</strong>');
    expect(html).toContain('<ul');
    expect(html).toContain('<li');
  });

  it('supports bold text, paragraphs, bullet lists, numbered lists, and GFM tables', () => {
    const content = [
      'Intro paragraph with **bold highlight**.',
      '',
      '1. First option',
      '2. Second option',
      '',
      '- Bullet A',
      '- Bullet B',
      '',
      '| Dish | Price |',
      '| --- | --- |',
      '| Gulab Jamun | ₹120 |',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(AssistantMarkdown, { content }));

    expect(html).toContain('<p');
    expect(html).toContain('bold highlight</strong>');
    expect(html).toContain('<ol');
    expect(html).toContain('First option</li>');
    expect(html).toContain('Second option</li>');
    expect(html).toContain('<ul');
    expect(html).toContain('Bullet A</li>');
    expect(html).toContain('<table');
    expect(html).toContain('<thead');
    expect(html).toContain('Gulab Jamun</td>');
    expect(html).toContain('₹120</td>');
  });

  it('enforces safe link handling and blocks dangerous protocols and raw HTML', () => {
    expect(sanitizeMarkdownUrl('https://example.com/menu')).toBe('https://example.com/menu');
    expect(sanitizeMarkdownUrl('http://example.com')).toBe('http://example.com/');
    expect(sanitizeMarkdownUrl('mailto:help@twiggy.example')).toBe('mailto:help@twiggy.example');
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBe('');

    const content = [
      '[Safe Link](https://example.com/menu)',
      '[Email](mailto:help@twiggy.example)',
      '[Unsafe JS](javascript:alert(1))',
      '[Unsafe Data](data:text/html,boom)',
      '<script>alert("xss")</script>',
    ].join('\n\n');

    const html = renderToStaticMarkup(createElement(AssistantMarkdown, { content }));

    expect(html).toContain('href="https://example.com/menu"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('href="mailto:help@twiggy.example"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).toContain('Unsafe JS</span>');
    expect(html).not.toContain('<script>');
  });

  it('handles incomplete Markdown during SSE streaming without throwing', () => {
    const partials = [
      '**Sweet Corner 85',
      '**Sweet Corner 85**\n- **Cuisine:',
      '1. First item\n2. **Second',
      '| Dish | Price |\n| --- |',
    ];

    for (const partial of partials) {
      const html = renderToStaticMarkup(createElement(AssistantMarkdown, { content: partial }));
      expect(typeof html).toBe('string');
      expect(html.length).toBeGreaterThan(0);
    }
  });

  it('renders assistant messages as Markdown while keeping user messages as plain text', () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      createElement(ChatView, {
        conversations: [],
        activeConversationId: null,
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'Show me **Sweet Corner 85** menu',
            toolTraces: [],
            createdAt: '2026-12-26T00:00:00.000Z',
          },
          {
            id: 'm2',
            role: 'assistant',
            content: '**Sweet Corner 85**\n\n**Cuisine:** Desserts',
            toolTraces: [],
            createdAt: '2026-12-26T00:00:01.000Z',
          },
        ],
        streaming: false,
        preview: null,
        approvalPrompt: null,
        previewInvalidated: false,
        lastPlacedOrder: null,
        userCity: 'Bengaluru',
        userDiet: 'veg',
        userAllergens: [],
        onSelectConversation: noop,
        onNewConversation: noop,
        onSendMessage: noop,
        onStopStream: noop,
        onApproveNormal: noop,
        onApproveHighValue: noop,
        onDeclineApproval: noop,
        onTrackOrder: noop,
      }),
    );

    // User bubble keeps literal ** markers untouched
    expect(html).toContain('Show me **Sweet Corner 85** menu');
    // Assistant bubble renders formatted <strong> tags
    expect(html).toContain('Sweet Corner 85</strong>');
    expect(html).toContain('Cuisine:</strong>');
  });
});
