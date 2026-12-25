import { DomHandler, isTag, isText, hasChildren, type AnyNode, type Document, type Element } from "domhandler";
import { Parser } from "htmlparser2";

/** 브라우저도 이 깊이까지만 겹친다. 더 깊으면 처리 시간이 깊이의 제곱으로 늘어난다. */
const MAX_DEPTH = 512;

class DepthLimitedHandler extends DomHandler {
  private depth = 0;

  override onopentag(name: string, attribs: Record<string, string>): void {
    if (++this.depth > MAX_DEPTH) throw new Error("HTML is nested too deeply");
    super.onopentag(name, attribs);
  }

  override onclosetag(): void {
    this.depth -= 1;
    super.onclosetag();
  }
}

/** 외부 페이지를 읽는다. 지나치게 깊게 겹친 페이지는 예외를 던진다. */
export function parseHtml(html: string): Document {
  const handler = new DepthLimitedHandler();
  new Parser(handler).end(html);
  return handler.root;
}

type ElementTest = (element: Element) => boolean;

/**
 * 조건에 맞는 요소를 문서 순서대로 찾는다. 찾은 요소의 안쪽은 다시 보지 않으므로
 * 겹친 요소는 바깥쪽 하나만 나오고, 걸리는 시간은 페이지 크기에 비례한다.
 */
export function findOutermost(
  root: Document | Element,
  matches: ElementTest,
  isSkipped: ElementTest = () => false
): Element[] {
  const found: Element[] = [];
  const visit = (parent: Document | Element): void => {
    for (const child of parent.children) {
      if (!isTag(child) || isSkipped(child)) continue;
      if (matches(child)) found.push(child);
      else visit(child);
    }
  };
  visit(root);
  return found;
}

export function readText(node: AnyNode, isSkipped: ElementTest): string {
  if (isText(node)) return node.data;
  if (!hasChildren(node) || (isTag(node) && isSkipped(node))) return "";
  return node.children.map((child) => readText(child, isSkipped)).join("");
}
