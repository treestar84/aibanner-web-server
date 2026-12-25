import { selectAll } from "css-select";
import { DomHandler, isTag, type AnyNode, type Document, type Element } from "domhandler";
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

/** 주어진 노드와 그 아래에서 선택자에 맞는 요소를 문서 순서대로 찾는다. */
export function findElements(selector: string, nodes: AnyNode | AnyNode[]): Element[] {
  return selectAll<AnyNode, Element>(selector, nodes).filter(isTag);
}
