import { Marked } from "marked";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = text => text.replace(/[&<>"']/gu, character => entities[character]);

const markdown = new Marked({
  breaks: true,
  renderer: {
    // Tutor text can quote markup. Render it as text and keep images from making requests.
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      let url;
      try { url = new URL(href); }
      catch { return label; }
      if (url.protocol !== "http:" && url.protocol !== "https:") return label;
      return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  },
});

export function formatNetflixChatMarkdown(text) {
  return markdown.parse(text);
}
