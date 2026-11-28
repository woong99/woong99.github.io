# dev-blog

Astro로 만든 개인 개발 블로그. 글은 마크다운 파일로 쓰고, `main`에 push하면 GitHub Pages로 배포된다.

## 실행

```bash
npm install
npm run dev       # http://localhost:4321 (draft 글도 보임)
npm run build     # dist/ 에 정적 파일 생성
npm run preview   # 빌드 결과 확인
```

Node 22.23 이상이 필요하다 (Astro 7).

## 글 쓰기

`src/content/posts/`에 `.md` 파일을 추가한다. 파일 이름이 주소가 된다.
`src/content/posts/my-post.md` → `/posts/my-post/`

```markdown
---
title: '글 제목'
description: '목록과 검색 결과에 보일 한두 문장 요약'
pubDate: 2026-11-28
tags: ['kafka', 'spring']
draft: false        # true 면 개발 서버에서만 보이고 배포되지 않는다
# updatedDate: 2026-12-01
---

## 첫 번째 소제목

본문은 `##` 소제목부터 시작한다. 제목(h1)은 frontmatter 의 title 로 만들어진다.
```

- `##`, `###` 소제목은 자동으로 목차가 된다 (3개 이상일 때 표시).
- `**굵게**` 쓴 부분은 형광펜으로 표시된다. 핵심 수치나 문장에만 쓰는 걸 추천.
- 코드 블록은 언어를 적으면 하이라이팅된다 (```kotlin).
- 이미지는 `public/images/`에 넣고 `![설명](/images/파일.png)`로 쓴다.
- 링크 공유용 대표 이미지(1200x630)는 빌드할 때 제목과 태그로 자동 생성된다 (`/og/<파일 이름>.png`, `src/og/render.ts`).

## 설정

블로그 이름, 설명, 배포 주소는 `src/site.ts`에서 바꾼다.

## 배포 (GitHub Pages)

1. GitHub에 `<계정>.github.io` 이름으로 레포를 만들고 push한다.
   - 다른 이름의 레포면 주소가 `<계정>.github.io/<레포>/`가 되므로 `astro.config.mjs`에 `base: '/<레포>'`를 추가해야 한다.
2. 레포 Settings > Pages > Source를 **GitHub Actions**로 바꾼다.
3. `main`에 push하면 `.github/workflows/deploy.yml`이 빌드해서 배포한다.

개인 도메인을 쓰려면 `public/CNAME`에 도메인을 적고 `src/site.ts`의 `url`을 바꾼다.

## 구조

```
src/
  content/posts/        글 (마크다운)
  content.config.ts     글 frontmatter 스키마
  site.ts               블로그 기본 정보
  layouts/Base.astro    공통 레이아웃 (head, 헤더, 푸터)
  components/PostList.astro
  pages/
    index.astro         글 목록 (연도별)
    posts/[...slug].astro  글 상세 (목차 포함)
    tags/               태그 목록, 태그별 글
    rss.xml.ts          RSS
    robots.txt.ts       robots.txt (사이트맵 위치 포함)
    og/, og.png.ts      대표 이미지 생성 (글별 / 기본)
  og/                   대표 이미지 렌더러와 폰트 (Pretendard, OFL)
  styles/global.css     디자인 토큰과 스타일
```
