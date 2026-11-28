import { getCollection, type CollectionEntry } from 'astro:content';

export type Post = CollectionEntry<'posts'>;

/** 게시된 글을 최신순으로. draft 는 개발 서버에서만 보인다. */
export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection('posts', ({ data }) => import.meta.env.DEV || !data.draft);
  return posts.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

export async function getTags(): Promise<Map<string, Post[]>> {
  const tags = new Map<string, Post[]>();
  for (const post of await getPosts()) {
    for (const tag of post.data.tags) {
      tags.set(tag, [...(tags.get(tag) ?? []), post]);
    }
  }
  return new Map([...tags].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])));
}

/** 한국어 기준 분당 약 500자. 코드 블록은 훑어보는 셈 치고 1/3 만 센다. */
export function readingMinutes(body = ''): number {
  const code = (body.match(/```[\s\S]*?```/g) ?? []).join('');
  const prose = body.replace(/```[\s\S]*?```/g, '');
  const chars = prose.replace(/\s/g, '').length + code.replace(/\s/g, '').length / 3;
  return Math.max(1, Math.round(chars / 500));
}

const dateFormat = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' });
const shortFormat = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' });

export const formatDate = (date: Date) => dateFormat.format(date);
export const formatShortDate = (date: Date) => shortFormat.format(date).replace(/\.$/, '');
export const isoDate = (date: Date) => date.toISOString();
