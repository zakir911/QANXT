import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { Card, ErrorNotice } from '../components/ui';

export interface CompliancePack { id: string; name: string; version: string; clauses: { id: string; title: string }[] }
interface ClauseStatus { id: string; title: string; status: string; explanation: string; evidence: string[] }
interface PackReport { id: string; name: string; version: string; failing: number; passing: number; noFinding: number; notTested: number; personChecks: number; clauses: ClauseStatus[] }
interface ComplianceReport { selected: string[]; packs: PackReport[]; summary: string }

const STATUS_LABEL: Record<string, string> = {
  failing: 'Failing', passing: 'Passing', 'no-finding': 'No open finding', 'not-tested': 'Not tested', 'person-check': 'Person check'
};
const STATUS_CLASS: Record<string, string> = {
  failing: 'text-red-700', passing: 'text-green-700', 'no-finding': 'text-slate-700', 'not-tested': 'text-amber-700', 'person-check': 'text-slate-500'
};

/**
 * CMP-015: the compliance rules that apply to this project, chosen here, each clause read
 * against what was tested. Each pack shows the edition it was written against.
 */
export function CompliancePanel({ projectId }: { projectId: string }) {
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const packs = useQuery({ queryKey: ['compliance-packs'], queryFn: () => apiRequest<CompliancePack[]>('/api/v1/compliance/packs') });
  const report = useQuery({
    queryKey: ['compliance', projectId], enabled: Boolean(projectId),
    queryFn: () => apiRequest<ComplianceReport>(`/api/v1/projects/${projectId}/compliance`)
  });
  useEffect(() => { if (report.data) setChosen(report.data.selected); }, [report.data]);
  const save = useMutation({
    mutationFn: () => apiRequest(`/api/v1/projects/${projectId}/compliance`, { method: 'PUT', body: { packs: chosen } }),
    onSuccess: async () => { setError(null); await queryClient.invalidateQueries({ queryKey: ['compliance', projectId] }); },
    onError: setError
  });

  return (
    <Card title="Compliance rules" description="Choose the rules that apply. Each clause is read against the findings and browser checks that bear on it. Test evidence, not a legal certification.">
      <fieldset className="flex flex-wrap gap-4" disabled={!can(Permissions.projectWrite)}>
        <legend className="sr-only">Rule packs</legend>
        {(packs.data ?? []).map(pack => (
          <label key={pack.id} className="flex items-center gap-2 text-sm" title={pack.version}>
            <input type="checkbox" checked={chosen.includes(pack.id)}
              onChange={e => setChosen(c => e.target.checked ? [...c, pack.id] : c.filter(x => x !== pack.id))} />
            {pack.name} <span className="text-xs text-slate-500">({pack.version})</span>
          </label>
        ))}
      </fieldset>
      {can(Permissions.projectWrite) && (
        <button type="button" className="btn-secondary mt-3" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save rules'}
        </button>
      )}
      {error ? <ErrorNotice error={error} /> : null}
      {report.data && <p className="mt-3 text-sm">{report.data.summary}</p>}
      {report.data?.packs.map(pack => (
        <section key={pack.id} className="mt-4" aria-label={pack.name}>
          <h3 className="text-sm font-semibold">{pack.name} <span className="font-normal text-slate-500">· {pack.version}</span></h3>
          <table className="mt-1 w-full text-sm">
            <thead><tr><th className="text-left">Clause</th><th className="text-left">Status</th><th className="text-left">Why</th></tr></thead>
            <tbody>
              {pack.clauses.map(clause => (
                <tr key={clause.id}>
                  <td className="pr-2 align-top">{clause.id} {clause.title}</td>
                  <td className={`pr-2 align-top ${STATUS_CLASS[clause.status] ?? ''}`}>{STATUS_LABEL[clause.status] ?? clause.status}</td>
                  <td className="align-top break-words">{clause.explanation}{clause.evidence.length > 0 ? ` ${clause.evidence.join('; ')}.` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </Card>
  );
}
