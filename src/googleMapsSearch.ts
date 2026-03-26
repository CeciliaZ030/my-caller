import { chromium, type Page } from "playwright";
import { config } from "./config.js";
import { scoreConstraint } from "./filterConstraints.js";
import type { PlaceCandidate, PlaceResult, SearchInput, SearchOptions } from "./types.js";

function normalize(value: string | undefined): string | undefined {
  const clean = value?.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  return clean && clean.length > 0 ? clean : undefined;
}

function phoneFromText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const match = value.match(/(?:\+1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/);
  return match?.[0];
}

function ratingFromText(value: string | undefined): { rating?: number; reviewCount?: number } {
  if (!value) {
    return {};
  }

  const match = value.match(/\b([1-5]\.\d)\s*\(?([\d,]+)?/);
  if (!match) {
    return {};
  }

  return {
    rating: Number(match[1]),
    reviewCount: match[2] ? Number(match[2].replace(/,/g, "")) : undefined
  };
}

export class GoogleMapsSearchService {
  async search(input: SearchInput, options: SearchOptions = {}): Promise<PlaceResult[]> {
    const trace = (message: string) => {
      options.onTrace?.(message);
    };

    const browser = await chromium.launch({ headless: config.playwrightHeadless });
    const context = await browser.newContext({
      locale: "en-US",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    });

    const page = await context.newPage();
    const query = `${input.query} near ${input.near}`;
    const url = `https://www.google.com/maps/search/${encodeURIComponent(query)}`;

    try {
      trace(`Opening Google Maps for "${query}"`);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForFunction(
        () => Boolean(document.querySelector('div[role="feed"]')) || Boolean(document.querySelector("h1")),
        undefined,
        { timeout: 20_000 }
      );
      await page.waitForTimeout(2_000);
      trace("Google Maps loaded. Collecting place candidates.");

      const feed = page.locator('div[role="feed"]').first();
      if (await feed.count()) {
        for (let index = 0; index < 5; index += 1) {
          await feed.evaluate((node) => {
            node.scrollBy(0, 2200);
          });
          await page.waitForTimeout(900);
        }
      }

      const candidates = await this.extractCandidates(page, Math.max((input.limit ?? 5) * 3, 10));
      trace(`Found ${candidates.length} candidate place links.`);
      const places: PlaceResult[] = [];

      for (const candidate of candidates) {
        trace(`Inspecting ${candidate.name}`);
        const detailPage = await context.newPage();
        try {
          await detailPage.goto(candidate.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
          await detailPage.waitForTimeout(2_000);
          const detail = await this.extractDetails(detailPage, candidate, input.constraint);
          places.push(detail);
          trace(
            `Result ${places.length}: ${detail.name}${detail.phoneNumber ? ` | ${detail.phoneNumber}` : ""}${detail.openStatus ? ` | ${detail.openStatus}` : ""}`
          );
        } catch {
          const fallbackMatch = scoreConstraint(
            {
              ...candidate,
              rawText: candidate.snippet
            },
            input.constraint
          );

          places.push({
            ...candidate,
            matched: fallbackMatch.matched,
            matchScore: fallbackMatch.score,
            matchReasons: fallbackMatch.reasons
          });
          trace(`Result ${places.length}: ${candidate.name} | fallback extraction only`);
        } finally {
          await detailPage.close();
        }

        if (places.length >= Math.max((input.limit ?? 5) * 2, 8)) {
          break;
        }
      }

      return places
        .sort((left, right) => {
          if (left.matched !== right.matched) {
            return left.matched ? -1 : 1;
          }

          return right.matchScore - left.matchScore;
        })
        .slice(0, input.limit ?? 5);
    } finally {
      await context.close();
      await browser.close();
    }
  }

  private async extractCandidates(page: Page, maxResults: number): Promise<PlaceCandidate[]> {
    const candidates = await page.evaluate(function (limit: number) {
      function clean(value: string | null | undefined): string | undefined {
        return value?.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim() || undefined;
      }

      const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/maps/place/"]'));
      const seen = new Set<string>();
      const results: PlaceCandidate[] = [];

      for (let index = 0; index < anchors.length; index += 1) {
        const anchor = anchors[index];
        const href = anchor.href;
        if (!href || seen.has(href)) {
          continue;
        }

        const container =
          (anchor.closest('div[role="article"]') as HTMLElement | null) ??
          (anchor.closest("div.Nv2PK") as HTMLElement | null) ??
          (anchor.closest('[data-result-index]') as HTMLElement | null) ??
          anchor.parentElement;

        const snippet = clean(container?.innerText || anchor.innerText || anchor.getAttribute("aria-label"));
        const name = clean(anchor.getAttribute("aria-label") || snippet?.split("\n")[0]);

        if (!name) {
          continue;
        }

        seen.add(href);
        results.push({
          name,
          href,
          snippet
        });

        if (results.length >= limit) {
          break;
        }
      }

      return results;
    }, maxResults);

    return candidates;
  }

  private async extractDetails(page: Page, seed: PlaceCandidate, constraint?: string): Promise<PlaceResult> {
    const detail = await page.evaluate(function (candidate: PlaceCandidate) {
      function clean(value?: string | null): string | undefined {
        return value?.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim() || undefined;
      }

      function textOf(element?: Element | null): string | undefined {
        return clean((element as HTMLElement | null | undefined)?.innerText || element?.textContent);
      }

      const bodyText = clean(document.body.innerText);
      const heading = textOf(document.querySelector("h1"));
      const linksAndButtons = Array.from(document.querySelectorAll<HTMLAnchorElement | HTMLButtonElement>("a, button"));
      let addressNode: Element | null = null;
      let phoneNode: Element | null = null;
      let websiteNode: Element | null = null;
      let statusCandidate: string | undefined;

      for (let index = 0; index < linksAndButtons.length; index += 1) {
        const element = linksAndButtons[index];
        const itemId = element.getAttribute("data-item-id") || "";
        const label = clean(element.getAttribute("aria-label") || textOf(element));

        if (!addressNode && itemId.includes("address")) {
          addressNode = element;
        }
        if (!phoneNode && itemId.includes("phone")) {
          phoneNode = element;
        }
        if (!websiteNode && itemId.includes("authority")) {
          websiteNode = element;
        }
        if (!statusCandidate && label && /\b(open|closed)\b/i.test(label)) {
          statusCandidate = label;
        }
      }

      if (!websiteNode) {
        const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
        for (let index = 0; index < anchors.length; index += 1) {
          const href = anchors[index].href;
          if (href.startsWith("http") && !href.includes("google.com")) {
            websiteNode = anchors[index];
            break;
          }
        }
      }

      let categoryCandidate: string | undefined;
      if (bodyText) {
        const lines = bodyText.split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index].trim();
          if (/restaurant|bar|cafe|pharmacy|clinic|hotel|store|bakery|salon/i.test(line)) {
            categoryCandidate = line;
            break;
          }
        }
      }

      return {
        ...candidate,
        name: heading || candidate.name,
        address: textOf(addressNode),
        phoneNumber: textOf(phoneNode),
        website: websiteNode ? ((websiteNode as HTMLAnchorElement).href || textOf(websiteNode)) : undefined,
        openStatus: statusCandidate,
        category: categoryCandidate,
        rawText: bodyText
      };
    }, seed);

    const phoneNumber = phoneFromText(detail.phoneNumber) ?? phoneFromText(detail.rawText);
    const ratingData = ratingFromText(detail.rawText);
    const match = scoreConstraint(
      {
        ...detail,
        phoneNumber,
        rating: ratingData.rating,
        reviewCount: ratingData.reviewCount
      } as PlaceResult,
      constraint
    );

    return {
      ...detail,
      phoneNumber,
      rating: ratingData.rating,
      reviewCount: ratingData.reviewCount,
      matched: match.matched,
      matchScore: match.score,
      matchReasons: match.reasons
    };
  }
}
