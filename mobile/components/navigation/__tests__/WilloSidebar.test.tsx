import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import WilloSidebar, { SidebarItem } from '@/components/navigation/WilloSidebar';

function Icon({ color }: { color: string }) {
  return <Text testID={`icon-${color}`}>•</Text>;
}

function buildItems(onPresses: jest.Mock[] = []): SidebarItem[] {
  return [
    { key: 'home', label: 'Accueil', icon: (c) => <Icon color={c} />, onPress: onPresses[0] ?? jest.fn(), active: true },
    { key: 'book', label: 'Réserver', icon: (c) => <Icon color={c} />, onPress: onPresses[1] ?? jest.fn() },
    { key: 'space', label: 'Mes RDV', icon: (c) => <Icon color={c} />, onPress: onPresses[2] ?? jest.fn(), badge: 3 },
    { key: 'club', label: 'Mon Club', icon: (c) => <Icon color={c} />, onPress: onPresses[3] ?? jest.fn() },
  ];
}

test('render des 4 items + user name + collapse en mode étendu', async () => {
  await render(
    <WilloSidebar
      items={buildItems()}
      user={{ name: 'Randy', subtitle: '320 pts · Or' }}
      collapsed={false}
      onToggleCollapse={jest.fn()}
    />,
  );
  expect(screen.getByText('Accueil')).toBeTruthy();
  expect(screen.getByText('Réserver')).toBeTruthy();
  expect(screen.getByText('Mes RDV')).toBeTruthy();
  expect(screen.getByText('Mon Club')).toBeTruthy();
  expect(screen.getByText('Randy')).toBeTruthy();
  expect(screen.getByText('320 pts · Or')).toBeTruthy();
  expect(screen.getByTestId('willo-sidebar-collapse')).toBeTruthy();
});

test('mode réduit : labels items + nom user masqués, badge en absolute', async () => {
  await render(
    <WilloSidebar
      items={buildItems()}
      user={{ name: 'Randy', subtitle: '320 pts · Or' }}
      collapsed
      onToggleCollapse={jest.fn()}
    />,
  );
  expect(screen.queryByText('Accueil')).toBeNull();
  expect(screen.queryByText('Mon Club')).toBeNull();
  expect(screen.queryByText('Randy')).toBeNull();
  expect(screen.queryByText('320 pts · Or')).toBeNull();
  expect(screen.getByTestId('willo-sidebar-badge-collapsed')).toBeTruthy();
});

test('onPress sur un item déclenche son handler', async () => {
  const calls = [jest.fn(), jest.fn(), jest.fn(), jest.fn()];
  await render(
    <WilloSidebar
      items={buildItems(calls)}
      user={{ name: 'Randy' }}
      collapsed={false}
      onToggleCollapse={jest.fn()}
    />,
  );
  fireEvent.press(screen.getByTestId('willo-sidebar-row-book'));
  expect(calls[1]).toHaveBeenCalled();
});

test('onPress sur le bouton collapse appelle onToggleCollapse', async () => {
  const toggle = jest.fn();
  await render(
    <WilloSidebar items={buildItems()} user={null} collapsed={false} onToggleCollapse={toggle} />,
  );
  fireEvent.press(screen.getByTestId('willo-sidebar-collapse'));
  expect(toggle).toHaveBeenCalledTimes(1);
});

test('tap sur le user-block (onUserPress) route vers le profil', async () => {
  const onUserPress = jest.fn();
  await render(
    <WilloSidebar
      items={buildItems()}
      user={{ name: 'Randy', subtitle: '320 pts · Or' }}
      collapsed={false}
      onToggleCollapse={jest.fn()}
      onUserPress={onUserPress}
    />,
  );
  fireEvent.press(screen.getByTestId('willo-sidebar-user'));
  expect(onUserPress).toHaveBeenCalledTimes(1);
});

test("sans onUserPress, le user-block n'est pas Pressable (pas de testID)", async () => {
  await render(
    <WilloSidebar
      items={buildItems()}
      user={{ name: 'Randy' }}
      collapsed={false}
      onToggleCollapse={jest.fn()}
    />,
  );
  expect(screen.queryByTestId('willo-sidebar-user')).toBeNull();
});

test("badge string ('À TRAITER (2)') se rend comme chip gold", async () => {
  const items: SidebarItem[] = [
    { key: 'dashboard', label: 'Vue d\u2019ensemble', icon: (c) => <Icon color={c} />, onPress: jest.fn(), badge: 'À TRAITER (2)' },
  ];
  await render(
    <WilloSidebar items={items} user={null} collapsed={false} onToggleCollapse={jest.fn()} />,
  );
  expect(screen.getByTestId('willo-sidebar-badge')).toBeTruthy();
  expect(screen.getByText('À TRAITER (2)')).toBeTruthy();
});

test('tap sur le logo en mode réduit ré-ouvre la sidebar', async () => {
  const toggle = jest.fn();
  await render(
    <WilloSidebar
      items={buildItems()}
      user={{ name: 'Randy' }}
      collapsed
      onToggleCollapse={toggle}
    />,
  );
  // En collapsed, le bouton toggle de la top-right disparaît : seul le logo
  // sert de re-expand (spec NotebookLM, A2).
  expect(screen.queryByTestId('willo-sidebar-collapse')).toBeNull();
  fireEvent.press(screen.getByTestId('willo-sidebar-logo'));
  expect(toggle).toHaveBeenCalledTimes(1);
});

test("les 2 icônes du toggle coexistent en expanded (crossfade A4)", async () => {
  await render(
    <WilloSidebar
      items={buildItems()}
      user={null}
      collapsed={false}
      onToggleCollapse={jest.fn()}
    />,
  );
  // Les deux layers sont montées simultanément, seule leur opacité anime :
  // garantit qu'aucun swap sec ne survienne entre les 2 états.
  expect(screen.getByTestId('willo-sidebar-toggle-icon-close')).toBeTruthy();
  expect(screen.getByTestId('willo-sidebar-toggle-icon-open')).toBeTruthy();
});
