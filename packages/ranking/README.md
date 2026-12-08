# Organic discovery and fair distribution

The first implementation will be deterministic and measurable, not a black-box model.

Candidate signals:
- explicit user-selected interests and follows;
- topic and format relevance;
- meaningful viewing and voluntary interactions;
- hide, skip and "show less" feedback;
- freshness with a decay curve;
- creator-audience match;
- diversity and repetition penalties.

The experimental score weights in the architecture document are starting hypotheses only. Safety eligibility is a hard gate outside the score.

## Fair exploration

Reserve a bounded share of eligible impressions for creators with little recent reach. Apply relevance and safety constraints equally. Avoid fixed guarantees that can be gamed; monitor distribution by creator cohort, content quality and audience satisfaction. Do not use follower count as a dominant ranking feature.

## Anti-patterns

No paid reach, purchased engagement, engagement bait optimization, popularity-as-safety, or infinite feedback loops that reward compulsive use. Optimize for useful discovery and user satisfaction.
