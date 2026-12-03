import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../db/prisma.service.js';
import type { IngestContext, SourceAdapter } from '../context.js';
import { rssItems, rssText } from './notice-rss.js';

/**
 * Node.js 보안 릴리스 공지 (nodejs.org 블로그의 Vulnerability 글).
 * 역할: 보안 릴리스 예고와 릴리스 라인별 업데이트를 브리핑에 "Node.js 를 쓰는 프로젝트 확인" 항목으로 올린다.
 * 예고 글이 릴리스 날 같은 주소에서 결과 글로 바뀌므로, 최근 글은 매번 다시 읽는다.
 */
const FEED = 'https://nodejs.org/en/feed/vulnerability.xml';
const ORIGIN = 'https://nodejs.org';
/** 이 기간 안에 올라온(또는 바뀐) 글만 읽는다. 예고는 릴리스 1주일쯤 전에 나온다. */
const RECENT_MS = 14 * 86_400_000;
const MAX_POSTS = 3;
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export interface NodePost {
  slug: string;
  url: string;
  /** 제목의 릴리스 날짜 (예: "Wednesday, December 9, 2026 Security Releases") */
  releaseDate: Date | null;
  publishedAt: Date;
}

export interface NodePostContent {
  /** 결과 글이면 true, 예고 글이면 false */
  released: boolean;
  /** 릴리스 라인(예: "24")별 가장 높은 심각도 */
  lines: Map<string, string>;
  /** 릴리스 라인별 고친 버전 (결과 글에만 있음) */
  fixed: Map<string, string>;
}

export interface NodeNotice {
  externalId: string;
  title: string;
  url: string;
  publishedAt: Date;
  severity: string;
  /** 비어 있으면 모든 라인 (예고) */
  releaseLine: string | null;
}

/** 피드에서 보안 릴리스 글만 받는다. */
export function parseNodeRss(xml: string): NodePost[] {
  const posts: NodePost[] = [];
  for (const block of rssItems(xml)) {
    const title = rssText(block, 'title');
    let url: URL;
    try {
      url = new URL(rssText(block, 'link'));
    } catch {
      continue;
    }
    const path = /^\/en\/blog\/vulnerability\/([a-z0-9][a-z0-9-]{2,80})\/?$/.exec(url.pathname);
    const publishedAt = new Date(rssText(block, 'pubDate'));
    if (url.protocol !== 'https:' || url.hostname !== 'nodejs.org' || !path || !/security releases?$/i.test(title) || Number.isNaN(publishedAt.getTime())) continue;
    const date = /([a-z]+) (\d{1,2}), (\d{4})/i.exec(title);
    const month = date ? MONTHS.indexOf(date[1].toLowerCase()) : -1;
    posts.push({
      slug: path[1],
      url: `${ORIGIN}/en/blog/vulnerability/${path[1]}`,
      releaseDate: date && month >= 0 ? new Date(Date.UTC(Number(date[3]), month, Number(date[2]))) : null,
      publishedAt,
    });
  }
  return posts;
}

/** 글 본문에서 라인별 심각도와 고친 버전을 읽는다. 예고와 결과 글 모두 "highest severity ... in the 24.x release line is HIGH" 문장이 있다. */
export function parseNodePost(html: string): NodePostContent {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
  const lines = new Map<string, string>();
  for (const match of text.matchAll(/highest severity issue fixed in the (\d{1,3})\.x release line is (critical|high|medium|low)\b/gi)) {
    const severity = match[2].toUpperCase();
    const current = lines.get(match[1]);
    if (!current || SEVERITIES.indexOf(severity as (typeof SEVERITIES)[number]) < SEVERITIES.indexOf(current as (typeof SEVERITIES)[number])) lines.set(match[1], severity);
  }
  // "Downloads and release details" 제목 바로 뒤에 이어지는 "Node.js v24.22.3" 목록만 고친 버전으로 본다.
  const fixed = new Map<string, string>();
  const downloads = /Downloads and release details((?: Node\.js v\d{1,3}\.\d{1,4}\.\d{1,4}\b)+)/.exec(text);
  for (const match of (downloads?.[1] ?? '').matchAll(/v(\d{1,3})\.(\d{1,4})\.(\d{1,4})/g)) {
    if (!fixed.has(match[1])) fixed.set(match[1], `${match[1]}.${match[2]}.${match[3]}`);
  }
  return { released: /Security releases available|Updates are now available/i.test(text), lines, fixed };
}

/** 예고 글이면 예고 한 건, 결과 글이면 릴리스 라인마다 한 건 */
export function nodeNotices(post: NodePost, content: NodePostContent): NodeNotice[] {
  const lines = [...content.lines].sort((a, b) => Number(b[0]) - Number(a[0]));
  if (!content.released) {
    const severity = SEVERITIES.find((level) => lines.some(([, s]) => s === level)) ?? 'UNKNOWN';
    const when = post.releaseDate ? `${post.releaseDate.getUTCMonth() + 1}월 ${post.releaseDate.getUTCDate()}일 ` : '';
    return [{ externalId: post.slug, title: `Node.js ${when}보안 릴리스 예고`, url: post.url, publishedAt: post.publishedAt, severity, releaseLine: null }];
  }
  return lines.map(([line, severity]) => {
    const version = content.fixed.get(line);
    return {
      externalId: `${post.slug}:${line}`,
      title: `Node.js ${line} 보안 업데이트${version ? `(${version})` : ''}`,
      url: post.url,
      publishedAt: post.releaseDate ?? post.publishedAt,
      severity,
      releaseLine: line,
    };
  });
}

@Injectable()
export class NodejsAdapter implements SourceAdapter {
  readonly key = 'NODEJS' as const;

  constructor(private readonly prisma: PrismaService) {}

  async run(context: IngestContext): Promise<void> {
    const xml = await (await context.fetch(FEED, { redirect: 'error', timeoutMs: 30_000 })).text();
    // 점검 안내 페이지나 형식 변경을 "공지 0건, 정상"으로 넘기지 않는다.
    if (!/<rss[\s>]/.test(xml)) throw new Error('Node.js 보안 공지 응답이 RSS 형식이 아닙니다 (점검 중이거나 주소가 바뀌었을 수 있음).');
    const posts = parseNodeRss(xml);
    if (posts.length === 0) throw new Error('Node.js 보안 공지 RSS 에서 보안 릴리스 글을 찾지 못했습니다 (형식이 바뀌었을 수 있음).');
    const recent = posts.filter((post) => Date.now() - post.publishedAt.getTime() <= RECENT_MS).slice(0, MAX_POSTS);
    context.count('fetched', recent.length);
    for (const post of recent) {
      const content = parseNodePost(await (await context.fetch(post.url, { redirect: 'error', timeoutMs: 30_000 })).text());
      if (content.lines.size === 0) throw new Error(`Node.js 보안 공지 ${post.slug} 에서 릴리스 라인별 심각도를 읽지 못했습니다 (형식이 바뀌었을 수 있음).`);
      for (const notice of nodeNotices(post, content)) {
        const { externalId, ...data } = notice;
        const existing = await this.prisma.publicNotice.findUnique({ where: { source_externalId: { source: 'NODEJS', externalId } } });
        if (existing) {
          // 고친 버전이나 심각도가 나중에 채워질 수 있다. 처음 본 시각은 그대로 두어 브리핑에 다시 올리지 않는다.
          if (existing.title !== data.title || existing.severity !== data.severity) {
            await this.prisma.publicNotice.update({ where: { id: existing.id }, data: { title: data.title, severity: data.severity } });
          }
          continue;
        }
        await this.prisma.publicNotice.create({ data: { source: 'NODEJS', externalId, ...data } });
        context.count('upserted');
        context.count('changed');
      }
    }
  }
}
