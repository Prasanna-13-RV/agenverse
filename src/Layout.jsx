export function Brand() {
  return (
    <a className="brand" href="/" aria-label="AgenVerse office">
      <span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span>
      <span><strong>agenverse</strong><small>AI WORKFORCE OFFICE</small></span>
    </a>
  );
}

export function PageHeader({ active }) {
  const links = [
    ['/', 'Office'], ['/agents.html', 'Agents'], ['/skills.html', 'Skills'],
    ['/settings.html', 'Settings'], ['/help.html', 'Help'],
  ];
  return (
    <header className="page-header">
      <Brand />
      <nav className="page-nav" aria-label="Main">
        {links.map(([href, label]) => (
          <a key={href} href={href} aria-current={active === label.toLowerCase() ? 'page' : undefined}>{label}</a>
        ))}
        <AdminLink />
      </nav>
    </header>
  );
}
import { AdminLink } from './AdminLink.jsx';

