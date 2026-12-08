"""Use the prepared receipt only for the initial claim; all subsequent RPCs keep their ordinary fences."""
class RetryAdapter:
    def __init__(self, adapter, run, job):
        self.adapter, self.run, self.job = adapter, run, job

    def __getattr__(self, name):
        return getattr(self.adapter, name)

    def invoke(self, name, args):
        if name in ('claim_queued_classification_no_retry', 'claim_seoul_program_ai_no_retry',
                    'claim_myseoul_program_ai_no_retry'):
            return self.adapter.invoke('translation_retry_claim', {
                'p_run': self.run, 'p_job': self.job, 'p_worker_id': args['p_worker_id'],
                'p_lease_seconds': args['p_lease_seconds']})
        return self.adapter.invoke(name, args)
