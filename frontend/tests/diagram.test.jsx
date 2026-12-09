import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DiagramEditor, { autoLayout, DiagramCanvas } from '../src/components/DiagramEditor';
import { accessibilityViolations } from './setup';

const limits = { nodes: 40, edges: 80 };
const node = (id, type, name = id, over = {}) => ({ id, type, name, replicas: 1, notes: '', ...over });

function Harness({ initial = { nodes: [], edges: [] }, onChange = () => {} }) {
  const [d, setD] = useState(initial);
  return <DiagramEditor value={d} onChange={(next) => { setD(next); onChange(next); }} limits={limits} />;
}

describe('automatic layout', () => {
  it('puts components in columns by how far they are from the clients, without overlap', () => {
    const d = { nodes: [node('c', 'client'), node('lb', 'load_balancer'), node('a', 'service'), node('b', 'service'), node('db', 'database_sql')], edges: [{ from: 'c', to: 'lb' }, { from: 'lb', to: 'a' }, { from: 'lb', to: 'b' }, { from: 'a', to: 'db' }, { from: 'b', to: 'db' }] };
    const out = autoLayout(d);
    const at = Object.fromEntries(out.map((n) => [n.id, n]));
    expect(at.c.x).toBeLessThan(at.lb.x);
    expect(at.lb.x).toBeLessThan(at.a.x);
    expect(at.a.x).toBe(at.b.x);
    expect(at.a.x).toBeLessThan(at.db.x);
    expect(at.a.y).not.toBe(at.b.y);
    const boxes = out.map((n) => `${Math.round(n.x)},${Math.round(n.y)}`);
    expect(new Set(boxes).size).toBe(boxes.length);
  });

  it('copes with cycles, disconnected parts and an empty diagram', () => {
    const cyc = { nodes: [node('a', 'service'), node('b', 'service'), node('z', 'cache')], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] };
    expect(autoLayout(cyc)).toHaveLength(3);
    expect(autoLayout({ nodes: [], edges: [] })).toEqual([]);
    for (const n of autoLayout(cyc)) expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
  });
});

describe('the diagram editor', () => {
  it('adds components, edits them and connects them with forms (no mouse needed)', async () => {
    const user = userEvent.setup();
    let last;
    render(<Harness onChange={(d) => { last = d; }} />);
    const palette = screen.getByRole('group', { name: 'Add a component' });
    await user.click(within(palette).getByRole('button', { name: /^Client$/ }));
    await user.click(within(palette).getByRole('button', { name: /^Service$/ }));
    await user.click(within(palette).getByRole('button', { name: /Relational database/ }));
    expect(last.nodes.map((n) => n.type)).toEqual(['client', 'service', 'database_sql']);

    // the newest component is selected: rename it and give it two copies
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Links DB');
    await user.clear(screen.getByLabelText('Copies (replicas)'));
    await user.type(screen.getByLabelText('Copies (replicas)'), '2');
    expect(last.nodes[2]).toMatchObject({ name: 'Links DB', replicas: 2 });

    const connections = screen.getByRole('region', { name: 'Connections' });
    await user.selectOptions(within(connections).getByLabelText('From'), last.nodes[1].id);
    await user.selectOptions(within(connections).getByLabelText('To'), last.nodes[2].id);
    await user.type(within(connections).getByLabelText('What flows'), 'SQL');
    await user.click(within(connections).getByRole('button', { name: /Add connection/ }));
    expect(last.edges).toEqual([{ from: last.nodes[1].id, to: last.nodes[2].id, label: 'SQL', kind: 'sync' }]);
    expect(within(connections).getByText(/Service → Links DB \(SQL\)/)).toBeInTheDocument();
  });

  it('will not add an empty, self or duplicate connection', async () => {
    const user = userEvent.setup();
    let last;
    const start = { nodes: [node('a', 'client', 'A'), node('b', 'service', 'B')], edges: [] };
    render(<Harness initial={start} onChange={(d) => { last = d; }} />);
    const c = screen.getByRole('region', { name: 'Connections' });
    const add = within(c).getByRole('button', { name: /Add connection/ });
    expect(add).toBeDisabled();
    await user.selectOptions(within(c).getByLabelText('From'), 'a');
    await user.selectOptions(within(c).getByLabelText('To'), 'a');
    expect(add).toBeDisabled(); // a component cannot connect to itself
    await user.selectOptions(within(c).getByLabelText('To'), 'b');
    await user.click(add);
    await user.click(add);
    expect(last.edges).toHaveLength(1); // the same connection twice is one connection
  });

  it('removing a component removes the connections that used it', async () => {
    const user = userEvent.setup();
    let last;
    const start = { nodes: [node('a', 'client', 'A'), node('b', 'service', 'B'), node('c', 'cache', 'C')], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] };
    render(<Harness initial={start} onChange={(d) => { last = d; }} />);
    await user.selectOptions(screen.getByLabelText('Selected component'), 'b');
    await user.click(screen.getByRole('button', { name: /Remove this component/ }));
    expect(last.nodes.map((n) => n.id)).toEqual(['a', 'c']);
    expect(last.edges).toEqual([]);
  });

  it('stops adding at the limit', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 40 }, (_, i) => node(`n${i}`, 'service', `S${i}`));
    render(<DiagramEditor value={{ nodes: many, edges: [] }} onChange={() => {}} limits={limits} />);
    expect(within(screen.getByRole('group', { name: 'Add a component' })).getByRole('button', { name: /^Client$/ })).toBeDisabled();
    void user;
  });

  it('has no automatically detectable accessibility violations, empty or populated', async () => {
    const empty = render(<Harness />);
    expect(await accessibilityViolations(empty.container)).toEqual([]);
    empty.unmount();
    const full = render(<Harness initial={{ nodes: [node('a', 'client', 'Browser'), node('b', 'service', 'API', { replicas: 3 })], edges: [{ from: 'a', to: 'b', label: 'HTTPS', kind: 'sync' }] }} />);
    expect(await accessibilityViolations(full.container)).toEqual([]);
  });

  it('describes the diagram in words for screen reader users', () => {
    render(<DiagramCanvas diagram={{ nodes: [node('a', 'client', 'Browser'), node('b', 'service', 'API', { replicas: 3 })], edges: [{ from: 'a', to: 'b' }] }} />);
    expect(screen.getByRole('group', { name: /2 components and 1 connections/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'API, Service, 3 replicas' })).toBeInTheDocument();
  });
});

void vi;
