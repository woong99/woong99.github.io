// 글이 아닌 페이지(홈, 태그 등)에서 쓰는 기본 대표 이미지
import type { APIRoute } from 'astro';
import { renderOgImage } from '../og/render';
import { SITE } from '../site';

export const GET: APIRoute = async () => {
  const png = await renderOgImage({ title: SITE.description, footer: `${SITE.author}의 개발 블로그` });
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
};
