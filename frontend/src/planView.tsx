import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy, ListTree, Braces, TriangleAlert } from 'lucide-react';
import { type ExplainPlan, type PlanNode, formatCount, formatMs } from './explainPlan';

type PlanViewProps = {
  plan: ExplainPlan;
  /** The job's notice, e.g. that Explain Analyze's changes were rolled back. */
  notice?: string;
  onCopyText?: (text: string, what: string) => void;
};

/** An EXPLAIN (FORMAT JSON) result as a tree of plan nodes, the costliest one marked. */
export function PlanView({ plan, notice, onCopyText }: PlanViewProps) {
  const [mode, setMode] = useState<'tree' | 'json'>('tree');
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
  const warningCount = plan.nodes.reduce((sum, node) => sum + node.warnings.length, 0);
  const shareTotal = plan.nodes.reduce((sum, node) => sum + share(plan, node), 0) || 1;

  function toggle(id: number) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  const rows: PlanNode[] = [];
  (function visit(node: PlanNode) {
    rows.push(node);
    if (!collapsed.has(node.id)) {
      node.children.forEach(visit);
    }
  })(plan.root);

  return (
    <div className="plan-view">
      <header className="plan-view-header">
        <div className="value-panel-modes" role="tablist" aria-label="Show plan as">
          <button type="button" role="tab" aria-selected={mode === 'tree'} className={mode === 'tree' ? 'active' : ''} onClick={() => setMode('tree')}>
            <ListTree size={13} strokeWidth={2} /> Plan
          </button>
          <button type="button" role="tab" aria-selected={mode === 'json'} className={mode === 'json' ? 'active' : ''} onClick={() => setMode('json')}>
            <Braces size={13} strokeWidth={2} /> JSON
          </button>
        </div>
        <div className="plan-view-summary">
          <span>{plan.analyzed ? 'Explain Analyze' : 'Explain (estimates only)'}</span>
          {plan.planningTime !== undefined ? <span>Planning {formatMs(plan.planningTime)}</span> : null}
          {plan.executionTime !== undefined ? <span>Execution {formatMs(plan.executionTime)}</span> : null}
          <span>Total cost {formatCost(plan.root.totalCost)}</span>
          {notice ? <span className="plan-view-notice" title={notice}>{notice}</span> : null}
          {warningCount > 0 ? (
            <span className="plan-view-warning-count">
              <TriangleAlert size={13} strokeWidth={2} /> {warningCount} {warningCount === 1 ? 'warning' : 'warnings'}
            </span>
          ) : null}
        </div>
        {onCopyText ? (
          <button type="button" className="icon-button table-icon-button" aria-label="Copy plan JSON" title="Copy plan JSON" onClick={() => onCopyText(plan.json, 'the plan as JSON')}>
            <Copy size={14} strokeWidth={2} />
          </button>
        ) : null}
      </header>
      {mode === 'json' ? (
        <pre className="plan-view-json">{plan.json}</pre>
      ) : (
        <div className="plan-view-scroll">
          <table className="plan-table">
            <thead>
              <tr>
                <th>Node</th>
                {plan.analyzed ? (
                  <>
                    <th className="number" title="Time spent in this node and its children, over all loops">Time</th>
                    <th className="number" title="Rows per loop: found, and estimated">Rows</th>
                    <th className="number">Loops</th>
                  </>
                ) : (
                  <>
                    <th className="number" title="Estimated cost of this node and its children">Cost</th>
                    <th className="number" title="Estimated rows">Rows</th>
                  </>
                )}
                <th title={plan.analyzed ? 'Share of the time spent in this node alone' : 'Share of the estimated cost of this node alone'}>Own share</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((node) => {
                const percent = (share(plan, node) / shareTotal) * 100;
                const slowest = node.id === plan.slowestID;
                const neverRun = node.actual?.loops === 0;
                return (
                  <tr key={node.id} className={[slowest ? 'slowest' : '', neverRun ? 'never-run' : ''].filter(Boolean).join(' ') || undefined}>
                    <td className="plan-node" style={{ paddingLeft: 8 + node.depth * 18 }}>
                      <div className="plan-node-title">
                        {node.children.length > 0 ? (
                          <button
                            type="button"
                            className="plan-node-toggle"
                            aria-label={collapsed.has(node.id) ? `Expand ${node.title}` : `Collapse ${node.title}`}
                            aria-expanded={!collapsed.has(node.id)}
                            onClick={() => toggle(node.id)}
                          >
                            {collapsed.has(node.id) ? <ChevronRight size={13} strokeWidth={2} /> : <ChevronDown size={13} strokeWidth={2} />}
                          </button>
                        ) : (
                          <span className="plan-node-toggle" />
                        )}
                        <span className="plan-node-name">{node.title}</span>
                        {slowest ? <span className="plan-badge">{plan.analyzed ? 'slowest' : 'costliest'}</span> : null}
                        {neverRun ? <span className="plan-badge muted">never executed</span> : null}
                      </div>
                      {node.details.map((detail) => (
                        <div key={detail} className="plan-node-detail">{detail}</div>
                      ))}
                      {node.warnings.map((warning) => (
                        <div key={warning} className="plan-node-warning">
                          <TriangleAlert size={12} strokeWidth={2} /> {warning}
                        </div>
                      ))}
                    </td>
                    {node.actual ? (
                      <>
                        <td className="number">{formatMs(node.actual.totalTime)}</td>
                        <td className="number">
                          {formatCount(node.actual.rows)}
                          <span className="plan-estimate"> / {formatCount(node.planRows)}</span>
                        </td>
                        <td className="number">{formatCount(node.actual.loops)}</td>
                      </>
                    ) : (
                      <>
                        <td className="number">{formatCost(node.totalCost)}</td>
                        <td className="number">{formatCount(node.planRows)}</td>
                      </>
                    )}
                    <td className="plan-share">
                      <span className="plan-share-bar" style={{ width: `${Math.min(100, percent)}%` }} />
                      <span className="plan-share-text">{percent >= 0.05 ? `${percent.toFixed(1)}%` : '–'}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function share(plan: ExplainPlan, node: PlanNode) {
  return plan.analyzed ? node.actual?.selfTime ?? 0 : node.selfCost;
}

function formatCost(value: number) {
  return value.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
}
