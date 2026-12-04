import Chart from 'chart.js/auto';

const WS_URL = 'ws://localhost:21701';
const C_KM_PER_MS = 300; // швидкість світла в км/мс
const SAT_TTL_MS = 5000; // час, після якого вважаємо, що супутник вилетів із зони

const $ = (id) => document.getElementById(id);

const chart = new Chart($('plot'), {
    type: 'scatter',
    data: {
        datasets: [
            { label: 'Супутники', data: [], backgroundColor: '#b7791f', pointStyle: 'rectRot', pointRadius: 7 },
            { label: 'Аналітичний', data: [], backgroundColor: '#b42318', borderColor: '#b42318', pointStyle: 'crossRot', pointRadius: 7, borderWidth: 2 },
            { label: 'Чисельний (МНК)', data: [], backgroundColor: '#1f4ea8', borderColor: '#1f4ea8', borderWidth: 0, pointRadius: 6 },
        ],
    },
    options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
            legend: {
                labels: {
                    // щоб легенда не ставала напівпрозорою через масив затухання сліду
                    generateLabels: (c) =>
                        Chart.defaults.plugins.legend.labels.generateLabels(c).map((item) => ({
                            ...item,
                            fillStyle: c.data.datasets[item.datasetIndex].backgroundColor,
                            strokeStyle: c.data.datasets[item.datasetIndex].backgroundColor,
                        })),
                },
            },
        },
        scales: {
            x: { min: 0, max: 100, title: { display: true, text: 'X, км' } },
            y: { min: 0, max: 100, title: { display: true, text: 'Y, км' } },
        },
    },
});

const sats = new Map();
let trailAna = [];
let trailNum = [];
let lastPos = { x: 50, y: 50 };
let jumpAna = { sum: 0, n: 0, prev: null };
let jumpNum = { sum: 0, n: 0, prev: null };

// аналітична трилатерація; при виродженій геометрії (det ~ 0) повертаємо null
function solveAnalytical([s1, s2, s3]) {
    const A = 2 * (s2.x - s1.x), B = 2 * (s2.y - s1.y);
    const C = s1.r ** 2 - s2.r ** 2 - s1.x ** 2 + s2.x ** 2 - s1.y ** 2 + s2.y ** 2;
    const D = 2 * (s3.x - s2.x), E = 2 * (s3.y - s2.y);
    const F = s2.r ** 2 - s3.r ** 2 - s2.x ** 2 + s3.x ** 2 - s2.y ** 2 + s3.y ** 2;
    const det = E * A - B * D;

    if (Math.abs(det) < 1e-5) return null;
    return { x: (C * E - F * B) / det, y: (C * D - A * F) / -det };
}

// градієнтний спуск для МНК, похідні пораховані аналітично
function solveNumerical(active, start) {
    let { x, y } = start;
    const lr = 0.05;

    for (let i = 0; i < 150; i++) {
        let gx = 0, gy = 0;
        for (const s of active) {
            const dx = x - s.x, dy = y - s.y;
            const d = Math.hypot(dx, dy);
            if (d < 1e-9) continue; // уникаємо ділення на 0
            const k = (2 * (d - s.r)) / d;
            gx += k * dx;
            gy += k * dy;
        }
        x -= lr * gx;
        y -= lr * gy;
        if (Math.hypot(lr * gx, lr * gy) < 1e-5) break;
    }
    return { x, y };
}

function fadeColors(len, rgb) {
    return Array.from({ length: len }, (_, i) => `rgba(${rgb}, ${((i + 1) / len).toFixed(2)})`);
}

// сумуємо відстані між сусідніми точками для розрахунку середнього стрибка
function recordJump(stat, pt) {
    if (stat.prev) {
        stat.sum += Math.hypot(pt.x - stat.prev.x, pt.y - stat.prev.y);
        stat.n++;
    }
    stat.prev = pt;
}

function onMessage(raw) {
    const msg = JSON.parse(raw);
    const now = Date.now();
    sats.set(msg.id, { ...msg, r: C_KM_PER_MS * (msg.receivedAt - msg.sentAt), seen: now });

    // чистимо старі супутники
    for (const [id, s] of sats) {
        if (now - s.seen > SAT_TTL_MS) sats.delete(id);
    }

    const active = [...sats.values()].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, 3);
    if (active.length < 3) return;

    // фільтрація за розкидом часу отримання пакетів
    const times = active.map((s) => s.receivedAt);
    const spread = Math.max(...times) - Math.min(...times);
    $('time-spread').textContent = `${spread.toFixed(1)} мс`;

    if (spread > Number($('spread').value)) return;

    // для МНК стартуємо з аналітичного розв'язку, або з попередньої позиції якщо вилетіло далеко
    const ana = solveAnalytical(active);
    const start = ana && Math.abs(ana.x) < 200 && Math.abs(ana.y) < 200 ? ana : lastPos;
    const num = solveNumerical(active, start);
    lastPos = num;

    const maxTrail = Math.max(1, Number($('trail').value) || 25);
    if (ana) {
        trailAna.push(ana);
        if (trailAna.length > maxTrail) trailAna.shift();
        recordJump(jumpAna, ana);
        $('pos-ana').textContent = `${ana.x.toFixed(2)}, ${ana.y.toFixed(2)}`;
    }

    trailNum.push(num);
    if (trailNum.length > maxTrail) trailNum.shift();
    recordJump(jumpNum, num);
    $('pos-num').textContent = `${num.x.toFixed(2)}, ${num.y.toFixed(2)}`;

    $('samples').textContent = String(jumpNum.n);
    if (jumpAna.n) $('jump-ana').textContent = `${(jumpAna.sum / jumpAna.n).toFixed(3)} км`;
    if (jumpNum.n) $('jump-num').textContent = `${(jumpNum.sum / jumpNum.n).toFixed(3)} км`;

    chart.data.datasets[0].data = active.map((s) => ({ x: s.x, y: s.y }));
    chart.data.datasets[1].data = [...trailAna];
    chart.data.datasets[1].pointBorderColor = fadeColors(trailAna.length, '180, 35, 24');
    chart.data.datasets[2].data = [...trailNum];
    chart.data.datasets[2].pointBackgroundColor = fadeColors(trailNum.length, '31, 78, 168');
    chart.update();
}

function connect() {
    const ws = new WebSocket(WS_URL);
    ws.onopen = () => { $('status').dataset.state = 'online'; $('status-text').textContent = 'Підключено'; };
    ws.onmessage = (e) => onMessage(e.data);
    ws.onclose = () => {
        $('status').dataset.state = 'offline';
        $('status-text').textContent = 'Відключено';
        setTimeout(connect, 2000);
    };
}

$('clear').onclick = () => {
    trailAna = [];
    trailNum = [];
    jumpAna = { sum: 0, n: 0, prev: null };
    jumpNum = { sum: 0, n: 0, prev: null };
    $('samples').textContent = '0';
    $('jump-ana').textContent = '—';
    $('jump-num').textContent = '—';
    chart.data.datasets[1].data = [];
    chart.data.datasets[2].data = [];
    chart.update();
};

connect();