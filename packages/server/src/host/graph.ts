// 会话树拓扑：整棵树（根 + 递归分叉 + 所有子代理 + 各会话的原线段）共用一张轮次图。
// 只回节点 id / 首行摘要与接入关系，不下发消息体；客户端据此按当前会话切主线。
import type {
  Message,
  SessionGraphSession,
  SessionGraphTree,
  SessionGraphTurn,
  SessionLine,
} from '@tandem/protocol';
import type { SessionRecord } from '../types.js';
import type { Host } from '../host.js';
import { readLineFile, turnsOf } from '../conversation/index.js';

const PREVIEW_LENGTH = 160;
const MAX_TREE_SESSIONS = 200;

interface ItemNode extends SessionGraphTurn {
  /** 该节点在项内消息数组里的起始下标。 */
  start: number;
}

interface LineSegment {
  line: SessionLine;
  nodes: ItemNode[];
}

function firstLine(messages: readonly Message[], index: number): string {
  const message = messages[index];
  if (!message) return '';
  const texts: string[] = [];
  let image = false;
  for (const block of message.content) {
    if (block.type === 'text') texts.push(block.text);
    else if (block.type === 'image') image = true;
  }
  const line =
    texts
      .join('\n')
      .split('\n')
      .map((item) => item.replace(/\s+/g, ' ').trim())
      .find(Boolean) ?? '';
  const preview = line ? line : image ? '图片' : '';
  return preview.length > PREVIEW_LENGTH ? `${preview.slice(0, PREVIEW_LENGTH)}…` : preview;
}

/** 一条线上的节点：轮（用轮函数的起止下标）与摘要消息，按对话顺序。 */
function nodesOf(messages: readonly Message[], pinned: Set<string>): ItemNode[] {
  const nodes: ItemNode[] = turnsOf(messages).map((turn) => ({
    id: turn.id,
    preview: turn.preview,
    start: turn.start,
    ...(pinned.has(turn.id) ? { pinned: true } : {}),
  }));
  messages.forEach((message, index) => {
    if (!message.summary) return;
    nodes.push({ id: message.id, preview: firstLine(messages, index), summary: true, start: index });
  });
  return nodes.sort((a, b) => a.start - b.start);
}

function nodeAt(nodes: readonly ItemNode[], index: number): ItemNode | undefined {
  let found: ItemNode | undefined;
  for (const node of nodes) {
    if (node.start > index) break;
    found = node;
  }
  return found;
}

function upId(rec: SessionRecord): string | undefined {
  return rec.parentId ?? rec.forkedFrom?.sessionId;
}

/** 树根：沿 parentId / forkedFrom 一路向上，成环或父会话缺失时当前会话即根。 */
function rootOf(start: SessionRecord, byId: Map<string, SessionRecord>): SessionRecord {
  let current = start;
  const seen = new Set<string>([start.id]);
  for (let depth = 0; depth < 64; depth += 1) {
    const parentId = upId(current);
    if (!parentId) break;
    const parent = byId.get(parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    current = parent;
  }
  return current;
}

/** 整棵树：根 + 递归分叉/子代理（按父会话展开，超过上限截断）。 */
function treeMembers(root: SessionRecord, byId: Map<string, SessionRecord>): SessionRecord[] {
  const out: SessionRecord[] = [root];
  const seen = new Set<string>([root.id]);
  for (let i = 0; i < out.length && out.length < MAX_TREE_SESSIONS; i += 1) {
    const current = out[i]!;
    for (const rec of byId.values()) {
      if (seen.has(rec.id)) continue;
      if (upId(rec) !== current.id) continue;
      seen.add(rec.id);
      out.push(rec);
    }
  }
  return out;
}

function kindOf(rec: SessionRecord): SessionGraphSession['kind'] {
  if (rec.forkedFrom) return 'fork';
  if (rec.parentId) return 'subagent';
  return 'root';
}

function pinnedOf(rec: SessionRecord): Set<string> {
  return new Set(rec.pinnedTurns ?? []);
}

function segmentId(sessionId: string, lineId: string): string {
  return `${sessionId}#${lineId}`;
}

/** 原线段：原线里被压缩的那一段（到文件头的 upToMessageId 为止，含摘要节点）。 */
function segmentsOf(host: Host, rec: SessionRecord): LineSegment[] {
  const pinned = pinnedOf(rec);
  const segments: LineSegment[] = [];
  for (const line of rec.lines) {
    const file = readLineFile(host.home, rec.id, line.id);
    if (!file) throw new Error(`原线文件不存在：会话 ${rec.id}，线 ${line.id}`);
    const upToIndex = file.messages.findIndex((message) => message.id === file.header.upToMessageId);
    if (upToIndex < 0) {
      throw new Error(`原线里没有被压缩的那段：线 ${line.id}，消息 ${file.header.upToMessageId}`);
    }
    segments.push({ line, nodes: nodesOf(file.messages.slice(0, upToIndex + 1), pinned) });
  }
  return segments;
}

interface DispatchPoint {
  itemId: string;
  turnId: string;
}

/** Task 工具的 tool_use id → 发起它的节点（当前线与原线段的节点）。 */
function dispatchIndex(
  home: string,
  rec: SessionRecord,
  ownNodes: readonly ItemNode[],
  segments: readonly LineSegment[],
): Map<string, DispatchPoint> {
  const out = new Map<string, DispatchPoint>();
  const scan = (messages: readonly Message[], nodes: readonly ItemNode[], itemId: string) => {
    messages.forEach((message, index) => {
      if (message.role !== 'assistant') return;
      const node = nodeAt(nodes, index);
      if (!node) return;
      for (const block of message.content) {
        if (block.type !== 'tool_use' || block.name !== 'Task') continue;
        out.set(block.id, { itemId, turnId: node.id });
      }
    });
  };
  scan(rec.messages, ownNodes, rec.id);
  for (const segment of segments) {
    const file = readLineFile(home, rec.id, segment.line.id);
    if (!file) throw new Error(`原线文件不存在：会话 ${rec.id}，线 ${segment.line.id}`);
    scan(file.messages, segment.nodes, segmentId(rec.id, segment.line.id));
  }
  return out;
}

/**
 * 一棵会话树的拓扑：所有会话的独有轮次 + 原线段 + 接入关系。
 * 分叉复制来的祖先轮次不重复计入（消息 id 在复制时保留），由接入点指向祖先的轮次。
 * 调用方需先按可见性过滤会话列表。
 */
export function sessionGraph(
  host: Host,
  id: string,
  canSee: (rec: SessionRecord) => boolean = () => true,
): SessionGraphTree | undefined {
  const all = host.store.list();
  const byId = new Map(all.map((rec) => [rec.id, rec]));
  const start = byId.get(id);
  if (!start) return undefined;
  const root = rootOf(start, byId);
  const members = treeMembers(root, byId).filter(canSee);

  const fullNodes = new Map<string, ItemNode[]>();
  for (const rec of members) fullNodes.set(rec.id, nodesOf(rec.messages, pinnedOf(rec)));

  const segmentMap = new Map<string, LineSegment[]>();
  for (const rec of members) segmentMap.set(rec.id, segmentsOf(host, rec));

  // 来源会话的全部节点（当前线 + 原线段）：分叉复制来的祖先轮次在这些项里出现。
  const sourceNodes = new Map<string, Set<string>>();
  for (const rec of members) {
    const ids = new Set<string>();
    for (const node of fullNodes.get(rec.id) ?? []) ids.add(node.id);
    for (const segment of segmentMap.get(rec.id) ?? []) {
      for (const node of segment.nodes) ids.add(node.id);
    }
    sourceNodes.set(rec.id, ids);
  }

  // 分叉的独有轮次 = 自己的轮次去掉来源会话已有的轮次（复制时消息 id 保留）。
  const ownNodes = new Map<string, ItemNode[]>();
  for (const rec of members) {
    const full = fullNodes.get(rec.id) ?? [];
    const sourceId = rec.forkedFrom?.sessionId;
    const copied = sourceId ? sourceNodes.get(sourceId) : undefined;
    if (!copied) {
      ownNodes.set(rec.id, full);
      continue;
    }
    ownNodes.set(rec.id, full.filter((node) => !copied.has(node.id)));
  }

  const ownerOfTurn = new Map<string, string>();
  for (const rec of members) {
    for (const node of ownNodes.get(rec.id) ?? []) ownerOfTurn.set(node.id, rec.id);
  }
  for (const rec of members) {
    for (const segment of segmentMap.get(rec.id) ?? []) {
      const itemId = segmentId(rec.id, segment.line.id);
      for (const node of segment.nodes) {
        if (!ownerOfTurn.has(node.id)) ownerOfTurn.set(node.id, itemId);
      }
    }
  }

  const sessions: SessionGraphSession[] = [];
  for (const rec of members) {
    const nodes = ownNodes.get(rec.id) ?? [];
    // 待审批/等待回答也是用户要处理的状态：下发给会话图，在最新一轮显示等待标记（反馈1603#07）。
    const waiting = rec.status === 'waiting_permission';
    const base: SessionGraphSession = {
      id: rec.id,
      sessionId: rec.id,
      title: rec.title || '未命名会话',
      kind: kindOf(rec),
      ...(rec.status === 'running' ? { running: true } : {}),
      ...(waiting ? { waiting: true } : {}),
      turns: nodes.map(({ start: _start, ...turn }) => turn),
    };
    if (rec.forkedFrom) {
      const sourceId = rec.forkedFrom.sessionId;
      const full = fullNodes.get(rec.id) ?? [];
      const index = rec.forkedFrom.messageId
        ? rec.messages.findIndex((message) => message.id === rec.forkedFrom!.messageId)
        : full.length - 1;
      let turn = index >= 0 ? nodeAt(full, index) : undefined;
      let owner = turn ? ownerOfTurn.get(turn.id) : undefined;
      // 分叉点可能落在来源会话（或更上面的祖先）的历史里：演示/迁移出来的分叉不带复制历史。
      if (!turn || !owner) {
        const source = byId.get(sourceId);
        if (source) {
          const sourceFull = fullNodes.get(sourceId) ?? nodesOf(source.messages, pinnedOf(source));
          fullNodes.set(sourceId, sourceFull);
          const sourceIndex = rec.forkedFrom.messageId
            ? source.messages.findIndex((message) => message.id === rec.forkedFrom!.messageId)
            : sourceFull.length - 1;
          const hit = sourceIndex >= 0 ? nodeAt(sourceFull, sourceIndex) : undefined;
          if (hit) {
            turn = hit;
            owner = ownerOfTurn.get(hit.id) ?? sourceId;
          }
        }
      }
      if (!turn) turn = full[full.length - 1];
      base.parentId = sourceId;
      if (turn) {
        base.attachTurnId = turn.id;
        base.attachSessionId = owner ?? ownerOfTurn.get(turn.id) ?? sourceId;
      }
      sessions.push(base);
    } else if (rec.parentId) {
      const parent = byId.get(rec.parentId);
      base.parentId = rec.parentId;
      if (parent) {
        const parentFull = fullNodes.get(parent.id) ?? nodesOf(parent.messages, pinnedOf(parent));
        fullNodes.set(parent.id, parentFull);
        const parentOwn = ownNodes.get(parent.id) ?? parentFull;
        const dispatch = rec.parentToolUseId
          ? dispatchIndex(host.home, parent, parentOwn, segmentMap.get(parent.id) ?? []).get(rec.parentToolUseId)
          : undefined;
        const last = parentOwn[parentOwn.length - 1];
        if (dispatch) {
          base.attachTurnId = dispatch.turnId;
          base.attachSessionId = dispatch.itemId;
        } else if (last) {
          base.attachTurnId = last.id;
          base.attachSessionId = ownerOfTurn.get(last.id) ?? parent.id;
        }
      }
      sessions.push(base);
    } else {
      sessions.push(base);
    }

    // 原线段：一条原线里被压缩的那一段连续的轮，末端汇入接替它的摘要节点。
    for (const segment of segmentMap.get(rec.id) ?? []) {
      sessions.push({
        id: segmentId(rec.id, segment.line.id),
        sessionId: rec.id,
        title: base.title,
        kind: 'line',
        lineId: segment.line.id,
        parentId: rec.id,
        joinTurnId: segment.line.summaryId,
        turns: segment.nodes.map(({ start: _start, ...turn }) => turn),
      });
    }
  }

  return { rootId: root.id, sessionId: id, sessions };
}
