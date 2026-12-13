const PALETTE = ['#ff6b8b', '#ffb454', '#5ad1a5', '#5aa9ff', '#b48cff', '#ff8a5a', '#4fd6e0', '#e0d15a'];

export function colorFor(role) {
  let hash = 0;
  for (const char of String(role || '?')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export function ChainFlow({ chain }) {
  if (!chain?.length) return <p className="activity">No delegation yet. The chain appears once the Chief starts handing work to agents.</p>;
  return <ol className="chain" aria-label="Delegation flow">{chain.map((role, index) => <li key={index} className="chain-step" style={{ '--c': colorFor(role) }}><span className="chain-role">{role}</span>{index < chain.length - 1 && <span className="chain-arrow" aria-hidden="true">→</span>}</li>)}</ol>;
}
