/**
 * ProxGuard Zustand Store
 * Central state management for the audit engine.
 * Persists audit history to localStorage.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ConfigFileType, ParsedConfig, AuditReport, Finding, SecurityRule } from '../types';
import { parseAllConfigs } from '../parsers';
import { allRules } from '../rules';
import { generateAuditReport } from '../utils/scoring';
import { getSample, type SampleType } from '../data';

/** All config file types */
const CONFIG_FILE_TYPES: ConfigFileType[] = [
  'sshd_config',
  'user.cfg',
  'cluster.fw',
  'host.fw',
  'iptables',
  'nft',
  'lxc.conf',
  'storage.cfg',
  'datacenter.cfg',
  'pveproxy',
  'pveversion',
  'tfa.json',
];

/** Create empty config inputs */
function emptyConfigInputs(): Record<ConfigFileType, string> {
  const inputs: Partial<Record<ConfigFileType, string>> = {};
  for (const ft of CONFIG_FILE_TYPES) {
    inputs[ft] = '';
  }
  return inputs as Record<ConfigFileType, string>;
}

type RuleWithoutTest = Omit<SecurityRule, 'test'>;

/** Legacy summary-only history entry (kept for backward compatibility) */
interface LegacyStoredAuditReport {
  timestamp: number;
  overallGrade: AuditReport['overallGrade'];
  overallScore: number;
  sampleType?: string;
}

/** Serializable full report for localStorage (functions stripped from rules) */
export interface StoredFullReport extends Omit<AuditReport, 'findings' | 'categories'> {
  findings: Array<{
    rule: RuleWithoutTest;
    result: AuditReport['findings'][number]['result'];
  }>;
  categories: Array<{
    category: AuditReport['categories'][number]['category'];
    score: number;
    maxScore: number;
    findings: Array<{
      rule: RuleWithoutTest;
      result: AuditReport['findings'][number]['result'];
    }>;
  }>;
}

export type StoredHistoryEntry = StoredFullReport | LegacyStoredAuditReport;

const ruleById = new Map(allRules.map((rule) => [rule.id, rule]));

function isStoredFullReport(entry: StoredHistoryEntry): entry is StoredFullReport {
  return Array.isArray((entry as StoredFullReport).categories) && Array.isArray((entry as StoredFullReport).findings);
}

function serializeReport(report: AuditReport): StoredFullReport {
  return {
    ...report,
    findings: report.findings.map((finding) => ({
      rule: {
        id: finding.rule.id,
        category: finding.rule.category,
        severity: finding.rule.severity,
        title: finding.rule.title,
        description: finding.rule.description,
        remediation: finding.rule.remediation,
        remediationScript: finding.rule.remediationScript,
        cisBenchmark: finding.rule.cisBenchmark,
      },
      result: finding.result,
    })),
    categories: report.categories.map((category) => ({
      category: category.category,
      score: category.score,
      maxScore: category.maxScore,
      findings: category.findings.map((finding) => ({
        rule: {
          id: finding.rule.id,
          category: finding.rule.category,
          severity: finding.rule.severity,
          title: finding.rule.title,
          description: finding.rule.description,
          remediation: finding.rule.remediation,
          remediationScript: finding.rule.remediationScript,
          cisBenchmark: finding.rule.cisBenchmark,
        },
        result: finding.result,
      })),
    })),
  };
}

/** Build a fallback SecurityRule from stored metadata when rule no longer exists in codebase */
function buildFallbackRule(stored: RuleWithoutTest): SecurityRule {
  return {
    ...stored,
    test: () => ({ passed: false, evidence: 'Rule no longer available in current ruleset' }),
  };
}

function hydrateFinding(finding: StoredFullReport['findings'][number]): Finding {
  const rule = ruleById.get(finding.rule.id) ?? buildFallbackRule(finding.rule);
  const { result } = finding;
  return {
    rule: result.severity ? { ...rule, severity: result.severity } : rule,
    result,
  };
}

export function hydrateStoredReport(entry: StoredHistoryEntry): AuditReport | null {
  if (!isStoredFullReport(entry)) return null;

  return {
    ...entry,
    findings: entry.findings.map(hydrateFinding),
    categories: entry.categories.map((category) => ({
      category: category.category,
      score: category.score,
      maxScore: category.maxScore,
      findings: category.findings.map(hydrateFinding),
    })),
  };
}

interface AuditState {
  // Inputs
  configInputs: Record<ConfigFileType, string>;
  lastConfigInputs: Record<ConfigFileType, string>;
  parsedConfig: ParsedConfig | null;

  // Results
  auditReport: AuditReport | null;

  // History (persisted — full reports when available, supports legacy summary-only entries)
  history: StoredHistoryEntry[];

  // UI state
  isAuditing: boolean;
  comparisonPair: [number, number] | null;

  // Actions
  setConfigInput: (fileType: ConfigFileType, content: string) => void;
  runAudit: () => void;
  loadSample: (type: SampleType) => void;
  loadLastConfig: () => void;
  clearResults: () => void;
  clearHistory: () => void;
  deleteHistoryEntry: (timestamp: number) => void;
  setComparisonPair: (a: number, b: number) => void;
  clearComparison: () => void;
}

export const useAuditStore = create<AuditState>()(
  persist(
    (set, get) => ({
      // Initial state
      configInputs: emptyConfigInputs(),
      lastConfigInputs: emptyConfigInputs(),
      parsedConfig: null,
      auditReport: null,
      history: [],
      isAuditing: false,
      comparisonPair: null,

      /** Update a single config file's content */
      setConfigInput: (fileType: ConfigFileType, content: string) => {
        set((state) => ({
          configInputs: {
            ...state.configInputs,
            [fileType]: content,
          },
        }));
      },

      /** Run the full audit pipeline: parse → evaluate rules → score → report */
      runAudit: () => {
        set({ isAuditing: true });

        // Use setTimeout to allow UI to update with loading state
        setTimeout(() => {
          const { configInputs } = get();

          // Parse all configs
          const parsedConfig = parseAllConfigs(configInputs);

          // Generate audit report (null = nothing assessable)
          const auditReport = generateAuditReport(parsedConfig, allRules);

          if (!auditReport) {
            // Do not persist or display an unassessed empty audit
            set({
              parsedConfig,
              auditReport: null,
              isAuditing: false,
            });
            return;
          }

          // Add to history (store full serializable report)
          const historyEntry = serializeReport(auditReport);

          set((state) => ({
            parsedConfig,
            auditReport,
            isAuditing: false,
            lastConfigInputs: { ...configInputs },
            history: [historyEntry, ...state.history].slice(0, 50), // Keep last 50
          }));
        }, 100); // Small delay for UI responsiveness
      },

      /** Load a sample configuration set */
      loadSample: (type: SampleType) => {
        const sample = getSample(type);
        set({
          configInputs: { ...sample },
          parsedConfig: null,
          auditReport: null,
        });
      },

      /** Restore last audited config inputs */
      loadLastConfig: () => {
        const { lastConfigInputs } = get();
        set({
          // Saved inputs may predate newer file types; fill any missing ones with ''
          configInputs: { ...emptyConfigInputs(), ...lastConfigInputs },
          parsedConfig: null,
          auditReport: null,
        });
      },

      /** Clear all results (keep inputs) */
      clearResults: () => {
        set({
          parsedConfig: null,
          auditReport: null,
        });
      },

      /** Clear audit history */
      clearHistory: () => {
        set({ history: [], comparisonPair: null });
      },

      /** Delete a single history entry by timestamp */
      deleteHistoryEntry: (timestamp: number) => {
        set((state) => ({
          history: state.history.filter((e) => e.timestamp !== timestamp),
          comparisonPair: state.comparisonPair?.includes(timestamp) ? null : state.comparisonPair,
        }));
      },

      /** Set report pair for comparison by timestamps */
      setComparisonPair: (a: number, b: number) => {
        set({ comparisonPair: [a, b] });
      },

      /** Clear active comparison pair */
      clearComparison: () => {
        set({ comparisonPair: null });
      },
    }),
    {
      name: 'proxguard-storage',
      // Only persist history, comparison pair, and last audited configs
      partialize: (state) => ({
        history: state.history,
        comparisonPair: state.comparisonPair,
        lastConfigInputs: state.lastConfigInputs,
      }),
      // Gracefully migrate old summary history entries (v0) to union format (v1);
      // v2 adds the tfa.json input, so older saved inputs gain the missing keys
      version: 2,
      migrate: (persistedState, version) => {
        if (!persistedState || typeof persistedState !== 'object') return persistedState;

        const state = persistedState as {
          history?: unknown;
          comparisonPair?: unknown;
          lastConfigInputs?: unknown;
        };

        const history = Array.isArray(state.history) ? state.history : [];

        if (version < 1) {
          return {
            ...state,
            history,
            comparisonPair: null,
            lastConfigInputs: emptyConfigInputs(),
          };
        }

        return {
          ...state,
          history,
          comparisonPair: Array.isArray(state.comparisonPair) ? state.comparisonPair : null,
          lastConfigInputs:
            state.lastConfigInputs && typeof state.lastConfigInputs === 'object'
              ? {
                  ...emptyConfigInputs(),
                  ...(state.lastConfigInputs as Partial<Record<ConfigFileType, string>>),
                }
              : emptyConfigInputs(),
        };
      },
    }
  )
);
