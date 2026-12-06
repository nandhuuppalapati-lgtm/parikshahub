-- Date of birth for the merit tie-break (filled from application.confirmed.v1).
ALTER TABLE "exam_candidates" ADD COLUMN "dob" DATE;

-- Merit rank per normalisation run. Existing rows get their rank computed here, then the column is
-- required with no default (new rows always carry a rank).
ALTER TABLE "normalised_scores" ADD COLUMN "rank" INTEGER NOT NULL DEFAULT 0;
UPDATE "normalised_scores" n SET "rank" = r.rk
FROM (
  SELECT ns.run_id, ns.application_id,
         ROW_NUMBER() OVER (PARTITION BY ns.run_id
                            ORDER BY ns.normalised DESC, ns.wrong ASC, ec.dob ASC NULLS LAST, ns.application_id ASC) AS rk
  FROM "normalised_scores" ns LEFT JOIN "exam_candidates" ec ON ec.application_id = ns.application_id
) r
WHERE n.run_id = r.run_id AND n.application_id = r.application_id;
ALTER TABLE "normalised_scores" ALTER COLUMN "rank" DROP DEFAULT;

CREATE INDEX "normalised_scores_run_id_rank_idx" ON "normalised_scores"("run_id", "rank");
