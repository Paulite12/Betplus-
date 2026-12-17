import type { SourceId } from '../../src/types/prediction';
import type { ScanWindowBounds } from '../logic/timeWindow';

export type SectionKind =
  | 'homepage'
  | 'sport'
  | 'category'
  | 'competition'
  | 'date_page'
  | 'archive'
  | 'detail'
  | 'restricted'
  | 'other';

export interface AdapterCapabilities {
  supportsSitemap: boolean;
  supportsPagination: boolean;
  supportsDetailFollowUp: boolean;
  supportsDatePages: boolean;
}

export interface SectionDescriptor {
  url: string;
  label: string;
  kind: SectionKind;
  discoveredFrom: 'homepage' | 'nav' | 'sitemap' | 'sublink' | 'pagination';
  explicitSport?: string | null;
  categoryType?: string;
  isRestrictedHint?: boolean;
  dateHint?: string;
}

export interface VerbatimRawExtraction {
  rawId: string;
  pageUrl: string;
  sectionLabel: string;
  breadcrumbs: string[];
  rawSportLabel: string | null;
  adapterSectionSport: string | null;
  competitionText: string;
  homeTeamText: string;
  awayTeamText: string;
  dateText: string | null;
  timeText: string | null;
  isoDateTimeText: string | null;
  marketText: string;
  selectionText: string;
  oddsText: string | null;
  probabilityText: string | null;
  predictionText: string;
  sourceConfidence: string | null;
  detailUrl?: string | null;
  statusTextOnSource?: string | null;
  homeForm?: string[];
  awayForm?: string[];
  probabilities1X2?: { home?: number; draw?: number; away?: number };
  extraPayload?: Record<string, unknown>;
}

export interface AdapterParseResult {
  extractions: VerbatimRawExtraction[];
  nextPageUrls: string[];
  detailUrlsToFollow: string[];
  layoutFingerprint: string;
  isRestrictedPage: boolean;
  staleOrWrongDateCount: number;
}

export interface SourceAdapter {
  readonly id: SourceId;
  readonly name: string;
  readonly baseUrl: string;
  readonly sourceTimezone: string;
  readonly extractorVersion: string;
  readonly capabilities: AdapterCapabilities;
  readonly sectionSportMap: ReadonlyArray<{ pattern: RegExp; sport: string }>;

  isPredictionUrl(url: string): boolean;

  discoverSections(ctx: {
    homepageHtml: string;
    sitemapUrls: string[];
    window: ScanWindowBounds;
  }): SectionDescriptor[];

  parsePage(ctx: {
    url: string;
    html: string;
    section: SectionDescriptor;
    window: ScanWindowBounds;
    httpStatus: number;
  }): AdapterParseResult;

  parseDetailPage?(ctx: {
    url: string;
    html: string;
    parentExtraction: VerbatimRawExtraction;
    window: ScanWindowBounds;
  }): Partial<VerbatimRawExtraction>;
}
