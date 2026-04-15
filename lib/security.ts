export type SanitizeUrlOptions = {
  allowRelative?: boolean;
  allowAnchors?: boolean;
  allowDataImages?: boolean;
  allowDataDownloads?: boolean;
};

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const DROP_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
]);

const ALLOWED_TAGS = new Set([
  "a",
  "article",
  "blockquote",
  "br",
  "code",
  "del",
  "details",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "img",
  "input",
  "kbd",
  "label",
  "li",
  "ol",
  "p",
  "pre",
  "span",
  "strong",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

const ALLOWED_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height"]),
  input: new Set(["type", "checked", "disabled"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan"]),
};

const GLOBAL_ATTRIBUTE_RE = /^(?:class|title|role|tabindex)$/i;
const RELATIVE_URL_RE = /^(?:\/(?!\/)|\.\/|\.\.\/)/;
const DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i;
const DATA_DOWNLOAD_RE =
  /^data:(?:application\/[a-z0-9.+-]+|text\/[a-z0-9.+-]+|image\/[a-z0-9.+-]+);base64,[a-z0-9+/=\s]+$/i;
const DANGEROUS_PROTOCOL_RE = /^(?:javascript|vbscript|file|blob):/i;
const EMPTY_SET = new Set<string>();

function normalizeDataUrl(value: string): string {
  return value.replace(/\s+/g, "");
}

function isAllowedAttribute(tagName: string, attributeName: string): boolean {
  if (attributeName.startsWith("aria-") || attributeName.startsWith("data-")) {
    return true;
  }

  if (GLOBAL_ATTRIBUTE_RE.test(attributeName)) {
    return true;
  }

  return (ALLOWED_ATTRIBUTES[tagName] || EMPTY_SET).has(attributeName);
}

function sanitizeHtmlFallback(html: string): string {
  let output = String(html || "");

  output = output.replace(
    /<\s*(script|style|iframe|object|embed|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ""
  );
  output = output.replace(
    /<\s*(script|style|iframe|object|embed|link|meta)[^>]*\/?>/gi,
    ""
  );
  output = output.replace(
    /\son[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    ""
  );
  output = output.replace(
    /\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    ""
  );
  output = output.replace(
    /\s(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_match, attrName: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
      const rawValue = doubleQuoted ?? singleQuoted ?? bare ?? "";
      const safeValue =
        attrName.toLowerCase() === "src"
          ? sanitizeUrl(rawValue, { allowRelative: true, allowDataImages: true })
          : sanitizeUrl(rawValue, { allowRelative: true, allowAnchors: true });

      return safeValue ? ` ${attrName}="${safeValue}"` : "";
    }
  );

  return output;
}

export function sanitizeUrl(
  rawUrl: string,
  options: SanitizeUrlOptions = {}
): string | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;

  if (DANGEROUS_PROTOCOL_RE.test(trimmed)) {
    return null;
  }

  if (trimmed.startsWith("//")) {
    return null;
  }

  if (trimmed.startsWith("#")) {
    return options.allowAnchors ? trimmed : null;
  }

  if (trimmed.toLowerCase().startsWith("data:")) {
    const normalized = normalizeDataUrl(trimmed);

    if (options.allowDataImages && DATA_IMAGE_RE.test(normalized)) {
      return normalized;
    }

    if (options.allowDataDownloads && DATA_DOWNLOAD_RE.test(normalized)) {
      return normalized;
    }

    return null;
  }

  try {
    const parsed = new URL(trimmed);
    return SAFE_PROTOCOLS.has(parsed.protocol) ? trimmed : null;
  } catch {
    if (options.allowRelative && RELATIVE_URL_RE.test(trimmed)) {
      return trimmed;
    }
    return null;
  }
}

function sanitizeWithDom(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;

  const sanitizeNode = (node: Node): void => {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const element = node as HTMLElement;
    const tagName = element.tagName.toLowerCase();

    if (DROP_TAGS.has(tagName)) {
      element.remove();
      return;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      const parent = element.parentNode;
      const children = Array.from(element.childNodes);
      for (const child of children) {
        parent?.insertBefore(child, element);
        sanitizeNode(child);
      }
      element.remove();
      return;
    }

    for (const attribute of Array.from(element.attributes)) {
      const attrName = attribute.name.toLowerCase();
      const attrValue = attribute.value;

      if (attrName.startsWith("on") || attrName === "style") {
        element.removeAttribute(attribute.name);
        continue;
      }

      if (!isAllowedAttribute(tagName, attrName)) {
        element.removeAttribute(attribute.name);
        continue;
      }

      if (tagName === "a" && attrName === "href") {
        const safeHref = sanitizeUrl(attrValue, {
          allowRelative: true,
          allowAnchors: true,
        });
        if (!safeHref) {
          element.removeAttribute(attribute.name);
        } else {
          element.setAttribute("href", safeHref);
        }
        continue;
      }

      if (tagName === "img" && attrName === "src") {
        const safeSrc = sanitizeUrl(attrValue, {
          allowRelative: true,
          allowDataImages: true,
        });
        if (!safeSrc) {
          element.remove();
          return;
        }
        element.setAttribute("src", safeSrc);
        continue;
      }

      if (tagName === "a" && attrName === "target") {
        const normalizedTarget = attrValue.toLowerCase();
        if (normalizedTarget !== "_blank" && normalizedTarget !== "_self") {
          element.removeAttribute(attribute.name);
        } else {
          element.setAttribute("target", normalizedTarget);
        }
        continue;
      }

      if (attrName === "checked" || attrName === "disabled") {
        element.setAttribute(attribute.name, "");
      }
    }

    if (tagName === "a") {
      const href = element.getAttribute("href");
      const target = element.getAttribute("target");

      if (!href) {
        element.removeAttribute("target");
        element.removeAttribute("rel");
      } else if (target === "_blank") {
        element.setAttribute("rel", "noopener noreferrer");
      }
    }

    if (tagName === "input") {
      const type = (element.getAttribute("type") || "").toLowerCase();
      if (type !== "checkbox") {
        element.setAttribute("type", "checkbox");
      }
      element.setAttribute("disabled", "");
    }

    for (const child of Array.from(element.childNodes)) {
      sanitizeNode(child);
    }
  };

  for (const child of Array.from(template.content.childNodes)) {
    sanitizeNode(child);
  }

  return template.innerHTML;
}

export function sanitizeHtmlFragment(html: string): string {
  const source = String(html || "");
  if (!source) return "";

  try {
    if (typeof document === "undefined") {
      return sanitizeHtmlFallback(source);
    }
    return sanitizeWithDom(source);
  } catch {
    return sanitizeHtmlFallback(source);
  }
}

export function redactSensitiveText(value: string, maxLength = 2000): string {
  let text = String(value || "");

  text = text.replace(
    /("(?:code|key|token|authorization|accessToken|refreshToken|apiKey|api_key)"\s*:\s*")([^"]+)/gi,
    '$1[REDACTED]'
  );
  text = text.replace(
    /([?&](?:code|key|token|auth|authorization|apikey|api_key|access_token|refresh_token)=)[^&\s]+/gi,
    "$1[REDACTED]"
  );
  text = text.replace(/\blaunch:[^\s]+/gi, "launch:[REDACTED]");
  text = text.replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  text = text.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    "[REDACTED_JWT]"
  );
  text = text.replace(
    /\b(?:sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/g,
    "[REDACTED_SECRET]"
  );
  text = text.replace(/\b[A-Za-z0-9+/=_-]{80,}\b/g, "[REDACTED_LONG_TOKEN]");

  if (text.length > maxLength) {
    return `${text.slice(0, maxLength).trimEnd()}…[truncated]`;
  }

  return text;
}
