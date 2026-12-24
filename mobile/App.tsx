/// <reference types="expo/types/metro-require" />
import { useEffect, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Pressable, ScrollView, SectionList,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Icon from '@expo/vector-icons/Ionicons';
import { halls, items, menus, stations, type Food, type Hall, type Menu } from './menu';

const green = '#046A38';
const ink = '#15251E';
const muted = '#57685F';
const heartKey = 'dine49.favorites.v1';
const mealOrder = ['breakfast', 'brunch', 'lunch', 'dinner', 'late-night'];
const dateLabel = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString('en-US', {
  weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
});

// Font binaries stay local. A fresh checkout can still run with system fonts.
const fonts = require.context('./assets', false, /GeneralSans-.*\.otf$/);
const faces: Record<string, number> = {};
for (const [alias, weight] of Object.entries({ General: 'Regular', Semi: 'Semibold', Bold: 'Bold' })) {
  const file = './GeneralSans-' + weight + '.otf';
  if (fonts.keys().includes(file)) faces[alias] = fonts(file);
}

export default function App() {
  const [ready, error] = useFonts({ ...Icon.font, ...faces });
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      {ready || error ? <Dining /> : <ActivityIndicator style={s.page} color={green} />}
    </SafeAreaProvider>
  );
}

function Dining() {
  const [list, setList] = useState<Menu[]>([]);
  const [hall, setHall] = useState<Hall>('sovi');
  const [day, setDay] = useState('');
  const [meal, setMeal] = useState('');
  const [result, setResult] = useState<{ id: string; foods: Food[] }>();
  const [retry, setRetry] = useState(0);
  const [problem, setProblem] = useState('');
  const [query, setQuery] = useState('');
  const [onlySaved, setOnlySaved] = useState(false);
  const [saved, setSaved] = useState<string[]>();
  const [storageError, setStorageError] = useState(false);
  const [detail, setDetail] = useState<Food>();
  const [datesOpen, setDatesOpen] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(heartKey).then(value => setSaved(JSON.parse(value ?? '[]')))
      .catch(() => setStorageError(true));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    menus(controller.signal).then(data => {
      if (!controller.signal.aborted) setList(data);
      if (!data.length) setProblem('No menus have been posted yet.');
    }).catch(() => {
      if (!controller.signal.aborted) setProblem('Couldn’t load the menu dates.');
    });
    return () => controller.abort();
  }, [retry]);

  const available = list.filter(m => m.location === hall);
  const dates = [...new Set(available.map(m => m.service_date))];
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/New_York' });
  const date = dates.includes(day) ? day : dates.find(d => d <= today) ?? dates.at(-1);
  const options = available.filter(m => m.service_date === date)
    .sort((a, b) => mealOrder.indexOf(a.meal) - mealOrder.indexOf(b.meal));
  const selected = options.find(m => m.meal === meal) ?? options[0];
  const id = selected?.id;

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    items(id, controller.signal).then(foods => {
      if (!controller.signal.aborted) setResult({ id, foods });
    }).catch(() => {
      if (!controller.signal.aborted) setProblem('Couldn’t load this meal.');
    });
    return () => controller.abort();
  }, [id, retry]);

  function toggle(food: Food) {
    if (!saved) return;
    const next = saved.includes(food.food_id)
      ? saved.filter(key => key !== food.food_id) : [...saved, food.food_id];
    setSaved(next);
    AsyncStorage.setItem(heartKey, JSON.stringify(next)).catch(() => setStorageError(true));
  }

  function resetFilter() {
    setProblem('');
    setQuery('');
    setOnlySaved(false);
  }

  const foods = result?.id === id ? result?.foods : undefined;
  const groups = stations(foods ?? [], query, onlySaved ? saved ?? [] : undefined);
  const empty = !available.length && list.length ? 'No menus for this hall.'
    : !foods?.length ? 'No items posted for this meal.'
    : onlySaved && !query ? 'Tap a heart next to a dish to save it. No favorites in this meal yet.'
    : 'No matching dishes in this meal.';

  return (
    <SafeAreaView style={s.page}>
      <View style={s.header}>
        <View style={s.between}>
          <View style={{ width: 112, height: 32, overflow: 'hidden' }}>
            <Image accessibilityLabel="Dine49" source={require('./assets/dine49.png')}
              style={{ width: 216, height: 144, left: -52, top: -56 }} />
          </View>
          {date && <Pressable onPress={() => setDatesOpen(true)} style={s.date}>
            <Icon name="calendar-outline" size={16} color={green} />
            <Text style={s.small}>{dateLabel(date)}</Text>
            <Icon name="chevron-down" size={16} color={ink} />
          </Pressable>}
        </View>
        <View style={s.switcher}>
          {(Object.keys(halls) as Hall[]).map(key =>
            <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: key === hall }}
              style={[s.tab, key === hall && { backgroundColor: green }]}
              onPress={() => {
                if (key === hall) return;
                setHall(key); setDay(date ?? ''); setMeal(selected?.meal ?? ''); resetFilter();
              }}>
              <Text style={[s.label, key === hall && { color: 'white' }]}>{halls[key]}</Text>
            </Pressable>)}
        </View>
        <View style={s.between}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {options.map(m => <Pressable key={m.id} style={[s.meal, m.id === id && s.active]}
              accessibilityRole="tab" accessibilityState={{ selected: m.id === id }}
              onPress={() => { if (m.id !== id) { setMeal(m.meal); resetFilter(); } }}>
              <Text style={[s.label, { color: m.id === id ? green : muted, textTransform: 'capitalize' }]}>
                {m.meal.replaceAll('-', ' ')}
              </Text>
            </Pressable>)}
          </ScrollView>
          {date && date < today && <Text style={s.small}>Past menu</Text>}
        </View>
        <View style={s.row}>
          <View style={s.find}>
            <Icon name="search-outline" color={muted} size={19} />
            <TextInput style={s.input} value={query} onChangeText={setQuery}
              placeholder="Search dishes or stations" placeholderTextColor={muted} returnKeyType="search" />
            {!!query && <Pressable hitSlop={10} accessibilityLabel="Clear search" onPress={() => setQuery('')}>
              <Icon name="close" color={ink} size={18} />
            </Pressable>}
          </View>
          <Pressable style={[s.button, onlySaved && { backgroundColor: green }]}
            accessibilityRole="togglebutton" accessibilityState={{ checked: onlySaved }}
            accessibilityLabel="Show favorites only" onPress={() => setOnlySaved(!onlySaved)}>
            <Icon name={onlySaved ? 'heart' : 'heart-outline'} size={22} color={onlySaved ? 'white' : green} />
          </Pressable>
        </View>
        {storageError && <Text style={s.small}>Favorites storage unavailable on this device.</Text>}
      </View>
      <SectionList key={id} style={{ flex: 1 }} sections={groups} keyExtractor={food => food.item_id}
        keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}
        stickySectionHeadersEnabled
        renderSectionHeader={({ section }) => <View style={s.section}>
          <Text style={s.title}>{section.title}</Text>
          <Text style={s.small}>{section.data.length}</Text>
        </View>}
        renderItem={({ item }) => {
          const liked = saved?.includes(item.food_id);
          const protein = item.nutrients.find(n => n.name.startsWith('Protein'))?.value;
          const facts = [item.calories != null && item.calories + ' kcal', protein && protein + 'g protein', item.portion].filter(Boolean);
          return <View style={s.food}>
            <Pressable style={{ flex: 1, gap: 4 }} onPress={() => setDetail(item)} accessibilityRole="button">
              <Text style={s.label}>{item.name.trim()}</Text>
              {!!facts.length && <Text style={s.small}>{facts.join('   ·   ')}</Text>}
            </Pressable>
            <Pressable style={s.heart} disabled={!saved} onPress={() => toggle(item)}
              accessibilityLabel={(liked ? 'Unsave ' : 'Save ') + item.name}>
              <Icon name={liked ? 'heart' : 'heart-outline'} size={22} color={liked ? green : '#809288'} />
            </Pressable>
          </View>;
        }}
        ListEmptyComponent={<View style={s.empty}>
          {problem ? <>
            <Text style={s.body}>{problem}</Text>
            <Pressable style={s.tab} onPress={() => { setProblem(''); setRetry(retry + 1); }}>
              <Text style={[s.label, { color: green }]}>Try again</Text>
            </Pressable>
          </> : !list.length || (id && !foods) ? <ActivityIndicator color={green} /> :
            <Text style={s.body}>{empty}</Text>}
        </View>}
      />
      <Modal animationType="slide" visible={!!detail || datesOpen} transparent
        onRequestClose={() => { setDetail(undefined); setDatesOpen(false); }}>
        <View style={s.overlay}>
          <Pressable accessibilityLabel="Dismiss" style={{ flex: 1 }} onPress={() => { setDetail(undefined); setDatesOpen(false); }} />
          <View style={s.sheet}>
            <View style={s.between}>
              <Text style={s.title}>{detail?.name.trim() ?? 'Menu dates'}</Text>
              <Pressable style={s.button} accessibilityLabel="Close" onPress={() => { setDetail(undefined); setDatesOpen(false); }}>
                <Icon name="close" color={ink} size={20} />
              </Pressable>
            </View>
            <ScrollView>
              {detail ? <>
                {!!detail.description && <Text style={s.body}>{detail.description}</Text>}
                <Text style={s.heading}>Nutrition{detail.portion ? ' per ' + detail.portion : ''}</Text>
                {detail.nutrients.map((n, index) => <View key={index} style={s.food}>
                  <Text style={[s.body, { flex: 1 }]}>{n.name.replace(/\s*\([^)]+\)$/, '')}</Text>
                  <Text style={s.label}>{n.value} {n.uom}</Text>
                </View>)}
                {!!detail.ingredients && <>
                  <Text style={s.heading}>Ingredients</Text>
                  <Text style={s.body}>{detail.ingredients}</Text>
                </>}
              </> : dates.map(d => <Pressable key={d} style={s.food}
                onPress={() => { setDay(d); setDatesOpen(false); resetFilter(); }}>
                <Text style={[s.label, { color: date === d ? green : ink }]}>{dateLabel(d)}</Text>
                {date === d && <Text style={s.small}>Selected</Text>}
              </Pressable>)}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const line = '#E3EBE6';
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: 'white' },
  header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 10, gap: 12 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  date: { flexDirection: 'row', gap: 6, alignItems: 'center', minHeight: 44, flexShrink: 1 },
  switcher: { flexDirection: 'row', backgroundColor: '#F0F5F2', padding: 4, borderRadius: 16 },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 13 },
  label: { color: ink, fontFamily: faces.Semi ? 'Semi' : undefined, fontWeight: faces.Semi ? undefined : '600', fontSize: 16 },
  small: { color: muted, fontFamily: faces.General ? 'General' : undefined, fontSize: 13, flexShrink: 1 },
  meal: { paddingVertical: 10, marginRight: 22, borderBottomWidth: 3, borderBottomColor: 'transparent' },
  active: { borderBottomColor: green },
  find: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12,
    backgroundColor: '#F5F7F6', borderRadius: 12 },
  input: { fontFamily: faces.General ? 'General' : undefined, flex: 1, color: ink, minHeight: 46, fontSize: 15 },
  button: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: '#EDF6EF' },
  section: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'white', paddingTop: 16, paddingBottom: 8 },
  title: { fontFamily: faces.Bold ? 'Bold' : undefined, fontWeight: faces.Bold ? undefined : '700', fontSize: 23, letterSpacing: -0.6, color: ink, flexShrink: 1 },
  food: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    minHeight: 56, paddingVertical: 12, borderBottomWidth: 1, borderColor: line },
  heart: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  empty: { padding: 24, alignItems: 'center', gap: 12 },
  overlay: { flex: 1, backgroundColor: '#0A201858', justifyContent: 'flex-end' },
  sheet: { backgroundColor: 'white', maxHeight: '82%', borderTopLeftRadius: 26, borderTopRightRadius: 26,
    padding: 22, paddingBottom: 42, gap: 14 },
  body: { fontFamily: faces.General ? 'General' : undefined, color: muted, lineHeight: 22, fontSize: 15 },
  heading: { fontFamily: faces.Bold ? 'Bold' : undefined, fontWeight: faces.Bold ? undefined : '700', fontSize: 18, marginTop: 20, marginBottom: 8, color: green },
});

