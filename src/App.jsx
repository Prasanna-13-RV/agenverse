import { useCallback, useEffect, useState } from 'react';
import { AgentsPage, HelpPage, LoginPage, SettingsPage, SkillsPage } from './Pages.jsx';
import { OfficePage } from './Office.jsx';
import { NavigationContext } from './navigation.js';
import { AdminPage } from './Admin.jsx';

const pageRoutes = new Set(['/', '/index.html', '/agents.html', '/skills.html', '/settings.html', '/help.html', '/login.html', '/admin.html']);

function routeFor(pathname) {
  if (pathname === '/login.html') return 'login';
  if (pathname === '/admin.html') return 'admin';
  if (pathname === '/agents.html') return 'agents';
  if (pathname === '/skills.html') return 'skills';
  if (pathname === '/settings.html') return 'settings';
  if (pathname === '/help.html') return 'help';
  if (pathname === '/' || pathname === '/index.html') return 'office';
  return 'not-found';
}

export function App() {
  const [pathname, setPathname] = useState(location.pathname);
  const navigate = useCallback((href, replace = false) => {
    const url = new URL(href, location.href);
    if (replace) history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    else history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`);
    setPathname(url.pathname);
  }, []);

  useEffect(() => {
    const onPopState = () => setPathname(location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const onClick = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.target || link.hasAttribute('download')) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || !pageRoutes.has(url.pathname)) return;
    event.preventDefault();
    navigate(`${url.pathname}${url.search}${url.hash}`);
  };

  const route = routeFor(pathname);
  useEffect(() => {
    const titles = { login: 'Sign in', office: 'The Office', agents: 'Agents', skills: 'Skills', settings: 'Settings', help: 'Help', admin: 'Administrator' };
    document.title = `AgenVerse — ${titles[route] || 'Not found'}`;
  }, [route]);

  let page;
  if (route === 'login') page = <LoginPage />;
  else if (route === 'admin') page = <AdminPage />;
  else if (route === 'office') page = <OfficePage />;
  else if (route === 'agents') page = <AgentsPage />;
  else if (route === 'skills') page = <SkillsPage />;
  else if (route === 'settings') page = <SettingsPage />;
  else if (route === 'help') page = <HelpPage />;
  else page = <main className="page"><h1>Page not found</h1><a href="/">Return to the office</a></main>;

  return <NavigationContext.Provider value={navigate}><div onClick={onClick}>{page}</div></NavigationContext.Provider>;
}
