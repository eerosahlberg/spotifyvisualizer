// Palauttaa periodin nimen periodMode mukaan
function getPeriod(date, mode) {
	if (mode === 'day') {
		return date.toISOString().slice(0, 10);
	} else if (mode === 'week') {
		const year = date.getFullYear();
		const week = getWeekNumber(date);
		return `${year}-vko${week}`;
	} else if (mode === 'month') {
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
	} else if (mode === 'year') {
		return `${date.getFullYear()}`;
	}
	return '';
}
// Kuunteluminuuttien aggregointi periodin mukaan
function aggregateMinutesByPeriod(items, mode) {
	const counts = {};
	for (const item of items) {
		const date = new Date(getString(item, 'playedAt'));
		let period = '';
		if (mode === 'day') {
			period = date.toISOString().slice(0, 10);
		} else if (mode === 'week') {
			const year = date.getFullYear();
			const week = getWeekNumber(date);
			period = `${year}-vko${week}`;
		} else if (mode === 'month') {
			period = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
		} else if (mode === 'year') {
			period = `${date.getFullYear()}`;
		}
		const duration = getNumber(item, 'duration');
		counts[period] = (counts[period] || 0) + duration / 60000;
	}
	return Object.entries(counts)
		.map(([period, minutes]) => ({ period, minutes: Math.round(minutes) }))
		.sort((a, b) => comparePeriods(a.period, b.period));
}
// Ryhmittely periodin mukaan
function aggregateByPeriod(items, mode, key) {
	const counts = {};
	for (const item of items) {
		const date = new Date(getString(item, 'playedAt'));
		let period = '';
		if (mode === 'week') {
			const year = date.getFullYear();
			const week = getWeekNumber(date);
			period = `${year}-vko${week}`;
		} else if (mode === 'month') {
			period = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
		} else if (mode === 'year') {
			period = `${date.getFullYear()}`;
		}
		const value = getString(item, key);
		if (!period || !value) continue;
		counts[period] = counts[period] || {};
		counts[period][value] = (counts[period][value] || 0) + 1;
	}
	const result = {};
	for (const period in counts) {
		result[period] = Object.entries(counts[period])
			.map(([name, count]) => ({ name, count }))
			.sort((a, b) => b.count - a.count);
	}
	return result;
}
// Viikkonumero
function getWeekNumber(date) {
	const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
	const dayNum = d.getUTCDay() || 7;
	d.setUTCDate(d.getUTCDate() + 4 - dayNum);
	const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
	return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}
// Järjestysavain periodille: [vuosi, alajakso]. Alajakso on viikko, kuukausi tai 0 (vuosi).
function parsePeriod(period) {
	const year = Number(period.slice(0, 4));
	let sub = 0;
	if (period.includes('-vko')) {
		sub = Number(period.split('-vko')[1]);
	} else if (period.length > 4) {
		sub = Number(period.slice(5, 7));
	}
	return [year, sub];
}
// Numeerinen vertailu, jotta esim. vko10 tulee vko9:n jälkeen
function comparePeriods(a, b) {
	const [yearA, subA] = parsePeriod(a);
	const [yearB, subB] = parsePeriod(b);
	return yearA - yearB || subA - subB;
}
// Preprosessointi: suodatetaan peräkkäiset samat trackit, joiden playedAt-ero on yli 2x duration
function preprocessData(items) {
	if (!items.length) return [];
	const result = [];
	let prev = null;
	for (const item of items) {
		if (
			prev &&
			getString(item, 'trackName') === getString(prev, 'trackName') &&
			getString(item, 'artist') === getString(prev, 'artist')
		) {
			const playedAtPrev = new Date(getString(prev, 'playedAt')).getTime();
			const playedAtCurr = new Date(getString(item, 'playedAt')).getTime();
			const durationPrev = getNumber(prev, 'duration');
			if (playedAtCurr - playedAtPrev > 2 * durationPrev) {
				// Ero on yli 2x duration, säilytä vain ensimmäinen (eli prev)
				// Älä lisää tätä itemiä
				continue;
			}
		}
		result.push(item);
		prev = item;
	}
	return result;
}
import { useEffect, useState, useMemo } from 'react';
import './App.css';
import { DynamoDBClient, ScanCommand } from '@aws-sdk/client-dynamodb';
import { fromCognitoIdentityPool } from '@aws-sdk/credential-providers';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, LineChart, Line } from 'recharts';

const REGION = import.meta.env.VITE_AWS_REGION || 'eu-north-1';
const TABLE_NAME = import.meta.env.VITE_DYNAMO_TABLE || 'SpotifyHistory';
const IDENTITY_POOL_ID = import.meta.env.VITE_COGNITO_IDENTITY_POOL_ID || '';

function getString(item, key) {
	return item[key]?.S || '';
}
function getNumber(item, key) {
	return item[key]?.N ? Number(item[key].N) : 0;
}

function aggregateDuration(items, key) {
	let total = 0;
	for (const item of items) {
		total += getNumber(item, key);
	}
	return total;
}

function App() {
	// ...existing code...
	const [items, setItems] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(null);
	useEffect(() => {
		const fetchData = async () => {
			setLoading(true);
			setError(null);
			try {
				const client = new DynamoDBClient({
					region: REGION,
					credentials: IDENTITY_POOL_ID
						? fromCognitoIdentityPool({
								clientConfig: { region: REGION },
								identityPoolId: IDENTITY_POOL_ID,
							})
						: undefined,
				});
				const allItems = [];
				let lastEvaluatedKey;
				do {
					const command = new ScanCommand({
						TableName: TABLE_NAME,
						ExclusiveStartKey: lastEvaluatedKey,
					});
					const data = await client.send(command);
					if (data.Items) allItems.push(...data.Items);
					lastEvaluatedKey = data.LastEvaluatedKey;
				} while (lastEvaluatedKey);
				setItems(allItems);
			} catch (err) {
				setError(err.message || 'Virhe haettaessa dataa');
			} finally {
				setLoading(false);
			}
		};
		fetchData();
	}, []);

	// Tilastot
	const [periodMode, setPeriodMode] = useState('week'); // week, month, year
	// Poistettu käyttämättömät topTracks ja topArtists
	const totalMinutes = useMemo(() => Math.round(aggregateDuration(items, 'duration') / 60000), [items]);

	// Period-tilastot
	const processedItems = useMemo(() => preprocessData(items), [items]);
	const tracksByPeriod = useMemo(
		() => aggregateByPeriod(processedItems, periodMode, 'trackName'),
		[processedItems, periodMode],
	);
	const artistsByPeriod = useMemo(
		() => aggregateByPeriod(processedItems, periodMode, 'artist'),
		[processedItems, periodMode],
	);
	const minutesByPeriod = useMemo(() => aggregateMinutesByPeriod(processedItems, periodMode), [processedItems, periodMode]);
	const periods = useMemo(() => Object.keys(tracksByPeriod).sort(comparePeriods).reverse(), [tracksByPeriod]);

	return (
		<div className='App'>
			<h1>Spotify-historia DynamoDB:stä</h1>
			{loading && <p>Ladataan...</p>}
			{error && (
				<div style={{ color: 'red', margin: '1em 0' }}>
					<strong>Virhe:</strong> {error}
				</div>
			)}
			{!loading && !error && items.length === 0 && <p>Ei dataa saatavilla DynamoDB-taulusta.</p>}

			{!loading && !error && items.length > 0 && (
				<>
					<h2>Yhteensä kuunteluminuutteja: {totalMinutes}</h2>

					<div style={{ margin: '1em 0' }}>
						<label>Tilastointitaso: </label>
						<select value={periodMode} onChange={(e) => setPeriodMode(e.target.value)}>
							<option value='week'>Viikko</option>
							<option value='month'>Kuukausi</option>
							<option value='year'>Vuosi</option>
						</select>
					</div>

					{periods.map((period) => (
						<div key={period} style={{ marginBottom: '2em' }}>
							<h3>{period}</h3>
							<h4>Top 5 biisiä</h4>
							{tracksByPeriod[period]?.length > 0 ? (
								<ResponsiveContainer width='100%' height={260}>
									<BarChart
										data={tracksByPeriod[period].slice(0, 5).map((track) => {
											// Lasketaan kuunteluminuutit summana periodin ja biisin mukaan
											const minutes = processedItems
												.filter(
													(i) =>
														getString(i, 'trackName') === track.name &&
														getPeriod(new Date(getString(i, 'playedAt')), periodMode) === period,
												)
												.reduce((sum, i) => sum + getNumber(i, 'duration') / 60000, 0);
											return {
												...track,
												minutes: Math.round(minutes),
											};
										})}
										margin={{ top: 60, right: 40, left: 10, bottom: 60 }}
									>
										<Legend verticalAlign='top' />
										<CartesianGrid strokeDasharray='3 3' />
										<XAxis
											dataKey='name'
											interval={0}
											angle={-30}
											dy={30}
											tick={{ fontSize: 14, width: 120, wordBreak: 'break-all' }}
										/>
										<YAxis yAxisId='left' allowDecimals={false} />
										<YAxis yAxisId='right' orientation='right' allowDecimals={false} />
										<Tooltip />
										<Bar yAxisId='left' dataKey='count' fill='#8884d8' name='Toistot' />
										<Bar yAxisId='right' dataKey='minutes' fill='#ffb347' name='Kuunteluminuutit' />
									</BarChart>
								</ResponsiveContainer>
							) : (
								<p>Ei biisidataa saatavilla.</p>
							)}

							<h4>Top 5 artistia</h4>
							{artistsByPeriod[period]?.length > 0 ? (
								<ResponsiveContainer width='100%' height={260}>
									<BarChart
										data={artistsByPeriod[period].slice(0, 5).map((artist) => {
											// Lasketaan kuunteluminuutit summana periodin ja artistin mukaan
											const minutes = processedItems
												.filter(
													(i) =>
														getString(i, 'artist') === artist.name &&
														getPeriod(new Date(getString(i, 'playedAt')), periodMode) === period,
												)
												.reduce((sum, i) => sum + getNumber(i, 'duration') / 60000, 0);
											return {
												...artist,
												minutes: Math.round(minutes),
											};
										})}
										margin={{ top: 60, right: 40, left: 10, bottom: 60 }}
									>
										<Legend verticalAlign='top' />
										<CartesianGrid strokeDasharray='3 3' />
										<XAxis
											dataKey='name'
											interval={0}
											angle={-30}
											dy={30}
											tick={{ fontSize: 14, width: 120, wordBreak: 'break-all' }}
										/>
										<YAxis yAxisId='left' allowDecimals={false} />
										<YAxis yAxisId='right' orientation='right' allowDecimals={false} />
										<Tooltip />
										<Bar yAxisId='left' dataKey='count' fill='#82ca9d' name='Toistot' />
										<Bar yAxisId='right' dataKey='minutes' fill='#ffb347' name='Kuunteluminuutit' />
									</BarChart>
								</ResponsiveContainer>
							) : (
								<p>Ei artistidataa saatavilla.</p>
							)}
							<h4>Kuunteluminuutit periodin mukaan</h4>
							<ResponsiveContainer width='100%' height={220}>
								<LineChart data={minutesByPeriod} margin={{ top: 10, right: 20, left: 10, bottom: 5 }}>
									<CartesianGrid strokeDasharray='3 3' />
									<XAxis dataKey='period' />
									<YAxis allowDecimals={false} />
									<Tooltip />
									<Legend />
									<Line type='monotone' dataKey='minutes' stroke='#8884d8' name='Kuunteluminuutit' />
								</LineChart>
							</ResponsiveContainer>
						</div>
					))}
				</>
			)}
		</div>
	);
}

export default App;
