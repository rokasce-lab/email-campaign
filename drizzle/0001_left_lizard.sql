CREATE UNIQUE INDEX `approvals_one_live_per_person_idx` ON `approvals` (`campaign_id`,`gate`,`approved_by`) WHERE "approvals"."voided_at" is null;
