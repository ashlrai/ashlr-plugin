/**
 * db/index.ts — Re-exports the complete public API of the db layer.
 *
 * Existing callers import from `"../db.js"` which resolves to `db.ts` (the
 * facade). That facade re-exports from here. New callers may import from
 * `"../db/index.js"` directly — same public surface either way.
 *
 * Extracted from db.ts as part of Track C decomposition (v1.24).
 */

// Connection + lifecycle
export { getDb, _setDb, _resetDb } from "./connection";

// Users + auth
export type { User } from "./users";
export {
  createUser,
  getUserById,
  getUserByToken,
  getUserByEmail,
  getUserOrgId,
  getUserOrgRole,
  getUserGenomeKeyEncrypted,
  setUserGenomeKeyEncrypted,
  setUserAdmin,
  setLeaderboardOptIn,
  tryRecordDailyCapNotification,
  getUserByGitHubId,
  upsertGitHubIdentity,
  createMagicToken,
  getMagicToken,
  markMagicTokenUsed,
  countRecentMagicTokens,
  getOrCreateUserByEmail,
  issueApiToken,
  storePendingAuthToken,
  consumeVerifiedTokenForEmail,
  storePendingAuthTokenBySid,
  consumePendingAuthTokenBySid,
} from "./users";

// Stats + usage
export {
  upsertStatsUpload,
  getLatestUpload,
  aggregateUploads,
  bumpDailyUsage,
  checkDailyCap,
  getDailyUsage,
  logLlmCall,
  insertNudgeEvents,
  aggregateNudgeEvents,
} from "./stats";

// Billing + subscriptions + teams
export {
  setUserTier,
  getSubscriptionByUserId,
  userIsTrialEligible,
  getSubscriptionByStripeSubId,
  upsertSubscription,
  tryMarkStripeEventProcessed,
  deleteStripeEvent,
  getStripeProduct,
  upsertStripeProduct,
  getUserByStripeCustomerId,
  createTeam,
  getTeamForUser,
  listTeamMembers,
  createTeamInvite,
  getTeamInvite,
  listTeamInvites,
  revokeTeamInvite,
  acceptTeamInvite,
} from "./billing";

// Genome + key envelopes + personal genomes + policy + audit + webhooks
export type { GenomeSection, PolicyRules } from "./genome";
export {
  upsertGenome,
  getGenomeById,
  requireGenomeAccess,
  deleteGenome,
  bumpGenomeSeq,
  upsertGenomeSection,
  setEncryptionRequired,
  getGenomeSectionsSince,
  getGenomeSectionByPath,
  upsertGenomeConflict,
  getGenomeConflicts,
  resolveGenomeConflict,
  logGenomePush,
  setUserGenomePubkey,
  getUserGenomePubkey,
  upsertKeyEnvelope,
  getKeyEnvelopeForMember,
  listKeyEnvelopesForGenome,
  revokeKeyEnvelope,
  countRecentGenomePushes,
  getPersonalGenomeForUser,
  getPersonalGenomeByRepoUrl,
  listPersonalGenomesForUser,
  updateGenomeBuildStatus,
  createPolicyPack,
  getPolicyPackById,
  getCurrentPolicyPack,
  getPolicyPackHistory,
  getPolicyPackByVersion,
  setCurrentPolicyPack,
  appendAuditEvent,
  queryAuditEvents,
  streamAuditEvents,
  recordWebhookEvent,
  hasProcessedDelivery,
  updateWebhookEventStatus,
} from "./genome";

// Admin + status page
export {
  adminListUsers,
  adminGetRecentSignups,
  adminGetOverviewWithDeltas,
  adminGetRevenueTimeline,
  adminGetLlmUsageByTier,
  adminGetUserDetail,
  adminSetUserComp,
  adminGetRecentPayments,
  adminQueryAuditEvents,
  isBroadcastAllowed,
  markBroadcastSent,
  _resetBroadcastRateLimit,
  adminGetAllUserEmails,
  adminGetToolAdoption,
  adminGetHookLatency,
  adminGetGenomeCompressionTrend,
  adminGetWizardFunnel,
  adminGetWizardProConversion,
  insertHealthCheck,
  getLatestHealthChecks,
  getUptimeHistory,
  getRecentIncidents,
  getIncidentById,
  getIncidentUpdates,
  createIncident,
  appendIncidentUpdate,
  upsertStatusSubscriber,
  confirmStatusSubscriber,
  removeStatusSubscriber,
  countRecentSubscribeAttempts,
  // Stage 2: user-tier Pro stats
  userGetCostPerSessionHistogram,
  userGetGenomeGrowth,
  userGetCrossMachineTimeline,
  teamGetAggregates,
} from "./admin";
