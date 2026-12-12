import { useState, useRef, useEffect } from 'react';
import Editor from '@monaco-editor/react';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';

function App() {
  const [serverStatus, setServerStatus] = useState('waking'); // 'waking' | 'ready' | 'offline'
  const [code1, setCode1] = useState('// Click a flagged pair below to review their code here.\n');
  const [code2, setCode2] = useState('// Click a flagged pair below to review their code here.\n');
  const [singleResult, setSingleResult] = useState(null);

  const [batchResults, setBatchResults] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [jobProgress, setJobProgress] = useState(0);
  const [jobMessage, setJobMessage] = useState('');
  const [jobError, setJobError] = useState('');
  const [fileCache, setFileCache] = useState({});
  const [threshold, setThreshold] = useState(80);

  // --- Cluster UI State ---
  const [viewMode, setViewMode] = useState('clusters'); // 'clusters' | 'pairs'
  const [expandedClusters, setExpandedClusters] = useState({});

  // --- Auth & History State ---
  const [token, setToken] = useState(() => localStorage.getItem('token') || '');
  const [userEmail, setUserEmail] = useState(() => localStorage.getItem('userEmail') || '');
  const [authMode, setAuthMode] = useState('login');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [history, setHistory] = useState([]);

  const editor1Ref = useRef(null);
  const editor2Ref = useRef(null);
  const decorations1Ref = useRef(null);
  const decorations2Ref = useRef(null);
  const pollIntervalRef = useRef(null);

  const handleEditor1Mount = (editor) => {
    editor1Ref.current = editor;
    decorations1Ref.current = editor.createDecorationsCollection([]);
  };

  const handleEditor2Mount = (editor) => {
    editor2Ref.current = editor;
    decorations2Ref.current = editor.createDecorationsCollection([]);
  };

  // --- Cleanup Polling on Unmount ---
  const stopPolling = () => {
    if (pollIntervalRef.current) {
      clearTimeout(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopPolling();
  }, []);

  // --- Check for an Active Background Job on Page Load ---
  useEffect(() => {
    const checkActiveJob = async () => {
      try {
        const res = await fetch(`${API_BASE}/jobs/active`);
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.job_id && data.status === 'running') {
          setIsProcessing(true);
          setJobProgress(data.progress || 0);
          setJobMessage(data.message || 'Resuming active scan...');
          startPollingJob(data.job_id);
        }
      } catch (err) {
        console.error('Failed to check active job:', err);
      }
    };
    checkActiveJob();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let attempts = 0;

    const pingHealth = async () => {
      try {
        const res = await fetch(`${API_BASE}/health`);
        if (!cancelled && res.ok) {
          setServerStatus('ready');
          return;
        }
      } catch (err) {
        // Backend likely still cold-starting on Render
      }

      attempts += 1;
      if (!cancelled) {
        if (attempts < 12) {
          setServerStatus('waking');
          setTimeout(pingHealth, 4000);
        } else {
          setServerStatus('offline');
        }
      }
    };

    pingHealth();
    return () => { cancelled = true; };
  }, []);

  // --- Poll Job Progress Every 500ms ---
  const startPollingJob = (jobId) => {
    stopPolling();
    setJobError('');
    let consecutiveFailures = 0;

    const pollOnce = async () => {
      try {
        const res = await fetch(`${API_BASE}/jobs/${jobId}`);
        if (res.status === 404) {
          stopPolling();
          setIsProcessing(false);
          setJobError('Scan job expired or backend restarted. Please re-run.');
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        consecutiveFailures = 0;
        const data = await res.json();
        setJobProgress(data.progress || 0);
        setJobMessage(data.message || 'Processing...');

        if (data.status === 'completed') {
          stopPolling();
          setIsProcessing(false);
          setBatchResults(data.result);
          setFileCache(data.result.files_content || {});
          setExpandedClusters({ 1: true });
          setViewMode(data.result.clusters && data.result.clusters.length > 0 ? 'clusters' : 'pairs');
          if (localStorage.getItem('token')) {
            fetchHistory(localStorage.getItem('token'));
          }
          return;
        }

        if (data.status === 'failed') {
          stopPolling();
          setIsProcessing(false);
          setJobError(data.error || 'Background scan failed.');
          return;
        }

        pollIntervalRef.current = setTimeout(pollOnce, 1200);
      } catch (err) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) {
          stopPolling();
          setIsProcessing(false);
          setJobError('Lost connection to backend after 5 retries. The server may have restarted.');
          return;
        }
        setJobMessage(`Backend busy, retrying (${consecutiveFailures}/5)...`);
        pollIntervalRef.current = setTimeout(pollOnce, 1500);
      }
    };

    pollOnce();
  };

  // --- Fetch Saved Scan History ---
  const fetchHistory = async (activeToken = token) => {
    if (!activeToken) {
      setHistory([]);
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/history`, {
        headers: { Authorization: `Bearer ${activeToken}` }
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setHistory(data);
      }
    } catch (err) {
      console.error('Failed to fetch history:', err);
    }
  };

  useEffect(() => {
    fetchHistory(token);
  }, [token]);

  // --- Auth Handlers ---
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'login' ? '/login' : '/register';

    try {
      const res = await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailInput, password: passwordInput })
      });
      const data = await res.json();

      if (!res.ok) {
        setAuthError(data.detail || 'Authentication failed.');
        return;
      }

      localStorage.setItem('token', data.access_token);
      localStorage.setItem('userEmail', data.email);
      setToken(data.access_token);
      setUserEmail(data.email);
      setShowAuthModal(false);
      setEmailInput('');
      setPasswordInput('');
    } catch (err) {
      setAuthError('Could not connect to backend.');
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('userEmail');
    setToken('');
    setUserEmail('');
    setHistory([]);
  };

  // --- History Load / Delete Handlers ---
  const handleLoadHistoryScan = async (scanId, savedThreshold) => {
    if (isProcessing) return;
    try {
      const res = await fetch(`${API_BASE}/history/${scanId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) {
        alert('Failed to load saved scan.');
        return;
      }
      const data = await res.json();
      setThreshold(savedThreshold);
      setFileCache(data.files_content || {});
      setBatchResults(data);
      setExpandedClusters({ 1: true });
      setViewMode(data.clusters && data.clusters.length > 0 ? 'clusters' : 'pairs');
      applyHighlights([], []);
    } catch (err) {
      alert('Error loading scan from history.');
    }
  };

  const handleDeleteHistoryScan = async (scanId) => {
    if (isProcessing) return;
    try {
      const res = await fetch(`${API_BASE}/history/${scanId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        setHistory(prev => prev.filter(item => item.id !== scanId));
      }
    } catch (err) {
      alert('Failed to delete scan.');
    }
  };

  // --- Monaco Highlighting ---
  const applyHighlights = (blocks1, blocks2) => {
    if (editor1Ref.current && decorations1Ref.current) {
      const decs1 = (blocks1 || []).map(b => ({
        range: { startLineNumber: b.start, startColumn: 1, endLineNumber: b.end, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: 'moss-highlight',
          overviewRuler: { color: '#f14c4c', position: 1 }
        }
      }));
      decorations1Ref.current.set(decs1);
    }

    if (editor2Ref.current && decorations2Ref.current) {
      const decs2 = (blocks2 || []).map(b => ({
        range: { startLineNumber: b.start, startColumn: 1, endLineNumber: b.end, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: 'moss-highlight',
          overviewRuler: { color: '#f14c4c', position: 1 }
        }
      }));
      decorations2Ref.current.set(decs2);
    }
  };

  const handleSingleCompare = async () => {
    if (isProcessing) return;
    try {
      const response = await fetch(`${API_BASE}/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_code_1: code1, source_code_2: code2 })
      });
      const data = await response.json();
      setSingleResult(data);
      applyHighlights(data.shared_blocks_1, data.shared_blocks_2);
    } catch (error) {
      alert('Failed to connect to backend!');
    }
  };

  const handleBatchUpload = async (event) => {
    if (isProcessing) return;
    const files = Array.from(event.target.files);
    if (files.length < 2) {
      alert('Please select at least 2 files.');
      event.target.value = null;
      return;
    }

    setIsProcessing(true);
    setJobProgress(0);
    setJobMessage('Reading selected .cpp files...');
    setBatchResults(null);
    applyHighlights([], []);

    const fileReadPromises = files.map(file => {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve({ filename: file.name, source_code: e.target.result });
        reader.readAsText(file);
      });
    });

    const parsedFiles = await Promise.all(fileReadPromises);

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const response = await fetch(`${API_BASE}/compare-batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ files: parsedFiles, threshold: Number(threshold) })
      });

      const data = await response.json();
      if (!response.ok) {
        alert(data.detail || 'Batch processing failed!');
        setIsProcessing(false);
        return;
      }

      startPollingJob(data.job_id);
    } catch (error) {
      alert('Batch processing failed!');
      setIsProcessing(false);
    } finally {
      event.target.value = null;
    }
  };

  const handleZipUpload = async (event) => {
    if (isProcessing) return;
    const file = event.target.files[0];
    if (!file) return;

    setIsProcessing(true);
    setJobProgress(0);
    setJobMessage(`Uploading ${file.name}...`);
    setBatchResults(null);
    applyHighlights([], []);

    const formData = new FormData();
    formData.append('file', file);
    formData.append('threshold', threshold);

    try {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const response = await fetch(`${API_BASE}/compare-zip`, {
        method: 'POST',
        headers,
        body: formData
      });

      const data = await response.json();
      if (!response.ok) {
        alert(data.detail || 'ZIP processing failed!');
        setIsProcessing(false);
        return;
      }

      startPollingJob(data.job_id);
    } catch (error) {
      alert('Failed to upload ZIP to backend!');
      setIsProcessing(false);
    } finally {
      event.target.value = null;
    }
  };

  const loadPairIntoEditors = async (pair) => {
    const src1 = fileCache[pair.student_1] || '// Code not found';
    const src2 = fileCache[pair.student_2] || '// Code not found';
    setCode1(src1);
    setCode2(src2);
    applyHighlights([], []);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Backwards-compatible with older saved scans that already have highlights
    if (pair.shared_blocks_1 && pair.shared_blocks_2) {
      applyHighlights(pair.shared_blocks_1, pair.shared_blocks_2);
      return;
    }

    if (!fileCache[pair.student_1] || !fileCache[pair.student_2]) return;

    try {
      const response = await fetch(`${API_BASE}/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_code_1: src1, source_code_2: src2 })
      });
      if (response.ok) {
        const data = await response.json();
        applyHighlights(data.shared_blocks_1, data.shared_blocks_2);
      }
    } catch (err) {
      console.error('Failed to fetch on-demand highlights:', err);
    }
  };

  const toggleCluster = (clusterId) => {
    setExpandedClusters(prev => ({ ...prev, [clusterId]: !prev[clusterId] }));
  };

  const downloadCSV = () => {
    if (!batchResults || batchResults.suspicious_pairs.length === 0) return;

    // Map each student to their cluster ID if clusters exist
    const studentToCluster = {};
    (batchResults.clusters || []).forEach(c => {
      c.members.forEach(m => { studentToCluster[m] = c.cluster_id; });
    });

    let csvContent = 'Cluster ID,Student 1,Student 2,Similarity Score (%)\n';
    batchResults.suspicious_pairs.forEach(pair => {
      const cid = studentToCluster[pair.student_1] || '-';
      csvContent += `${cid},${pair.student_1},${pair.student_2},${pair.similarity_score}\n`;
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'anti_cheat_report.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const hasClusters = batchResults?.clusters && batchResults.clusters.length > 0;

  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif', backgroundColor: '#1e1e1e', color: '#d4d4d4', minHeight: '100vh' }}>
      <style>{`
        .moss-highlight {
          background-color: rgba(241, 76, 76, 0.3) !important;
        }
      `}</style>

      {/* Top Navigation & Auth Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', borderBottom: '1px solid #333', paddingBottom: '12px' }}>
        <h1 style={{ margin: 0, fontSize: '24px' }}>ASTra — C++ AST Anti-Cheat Engine</h1>
        <span style={{
            fontSize: '12px',
            padding: '3px 10px',
            borderRadius: '12px',
            fontWeight: 'bold',
            backgroundColor: serverStatus === 'ready' ? '#1e3a29' : serverStatus === 'waking' ? '#4a3b00' : '#3b1d1d',
            color: serverStatus === 'ready' ? '#89d185' : serverStatus === 'waking' ? '#ffcc00' : '#f14c4c',
            border: `1px solid ${serverStatus === 'ready' ? '#2e6b46' : serverStatus === 'waking' ? '#cca700' : '#f14c4c'}`
          }}>
            {serverStatus === 'ready' && '● Engine Ready'}
            {serverStatus === 'waking' && '⏳ Waking up server...'}
            {serverStatus === 'offline' && '● Engine Offline'}
        </span>
        <div>
          {token ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '14px', color: '#89d185' }}>● {userEmail}</span>
              <button
                onClick={handleLogout}
                disabled={isProcessing}
                style={{ padding: '6px 14px', cursor: isProcessing ? 'not-allowed' : 'pointer', opacity: isProcessing ? 0.5 : 1, backgroundColor: '#3a3d41', color: 'white', border: '1px solid #555', borderRadius: '4px' }}>
                Logout
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                onClick={() => { setAuthMode('login'); setAuthError(''); setShowAuthModal(true); }}
                style={{ padding: '6px 14px', cursor: 'pointer', backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>
                Login
              </button>
              <button
                onClick={() => { setAuthMode('register'); setAuthError(''); setShowAuthModal(true); }}
                style={{ padding: '6px 14px', cursor: 'pointer', backgroundColor: '#238636', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>
                Register
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Auth Modal */}
      {showAuthModal && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div style={{ backgroundColor: '#252526', padding: '24px', borderRadius: '8px', border: '1px solid #444', width: '340px' }}>
            <h2 style={{ marginTop: 0 }}>{authMode === 'login' ? 'Login' : 'Create Account'}</h2>
            <form onSubmit={handleAuthSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <input
                type="email"
                placeholder="Email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                style={{ padding: '10px', backgroundColor: '#1e1e1e', color: 'white', border: '1px solid #444', borderRadius: '4px' }}
              />
              <input
                type="password"
                placeholder="Password (min 6 chars)"
                required
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                style={{ padding: '10px', backgroundColor: '#1e1e1e', color: 'white', border: '1px solid #444', borderRadius: '4px' }}
              />
              {authError && <div style={{ color: '#f14c4c', fontSize: '13px' }}>{authError}</div>}
              <button
                type="submit"
                style={{ padding: '10px', cursor: 'pointer', backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>
                {authMode === 'login' ? 'Sign In' : 'Sign Up'}
              </button>
              <button
                type="button"
                onClick={() => setShowAuthModal(false)}
                style={{ padding: '8px', cursor: 'pointer', backgroundColor: 'transparent', color: '#aaa', border: '1px solid #444', borderRadius: '4px' }}>
                Cancel
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Side-by-Side Monaco Editors */}
      <div style={{ display: 'flex', gap: '20px', height: '40vh' }}>
        <div style={{ flex: 1, border: '1px solid #333', borderRadius: '4px', overflow: 'hidden' }}>
          <Editor
            height="100%"
            defaultLanguage="cpp"
            theme="vs-dark"
            value={code1}
            onChange={(val) => setCode1(val)}
            onMount={handleEditor1Mount}
          />
        </div>
        <div style={{ flex: 1, border: '1px solid #333', borderRadius: '4px', overflow: 'hidden' }}>
          <Editor
            height="100%"
            defaultLanguage="cpp"
            theme="vs-dark"
            value={code2}
            onChange={(val) => setCode2(val)}
            onMount={handleEditor2Mount}
          />
        </div>
      </div>

      <div style={{ textAlign: 'center', margin: '20px 0' }}>
        <button
          onClick={handleSingleCompare}
          disabled={isProcessing}
          style={{ padding: '10px 20px', fontSize: '16px', cursor: isProcessing ? 'not-allowed' : 'pointer', opacity: isProcessing ? 0.5 : 1, backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '4px' }}>
          Compare Pair
        </button>
      </div>

      {singleResult && (
        <div style={{ backgroundColor: '#252526', padding: '15px', borderRadius: '8px', border: '1px solid #333', textAlign: 'center', marginBottom: '40px' }}>
          <h3 style={{ color: singleResult.similarity_score >= threshold ? '#f14c4c' : '#89d185', margin: 0 }}>
            Pair Similarity: {singleResult.similarity_score}%
          </h3>
        </div>
      )}

      <hr style={{ borderColor: '#333', margin: '40px 0' }} />

      {/* Batch & ZIP Upload Section */}
      <div style={{ textAlign: 'center' }}>
        <h2>Batch Contest Analysis</h2>

        <div style={{ margin: '15px auto 25px', maxWidth: '400px', backgroundColor: '#252526', padding: '15px', borderRadius: '8px', border: '1px solid #333', opacity: isProcessing ? 0.6 : 1 }}>
          <label style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
            Flag Similarity Threshold: <span style={{ color: '#f14c4c' }}>{threshold}%</span>
          </label>
          <input
            type="range"
            min="50"
            max="100"
            disabled={isProcessing}
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            style={{ width: '100%', cursor: isProcessing ? 'not-allowed' : 'pointer' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#888', marginTop: '4px' }}>
            <span>50% (Strict)</span>
            <span>80% (Default)</span>
            <span>100% (Exact)</span>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'center', gap: '15px', flexWrap: 'wrap' }}>
          <label style={{
            display: 'inline-block', padding: '12px 24px', fontSize: '16px',
            cursor: isProcessing ? 'not-allowed' : 'pointer',
            opacity: isProcessing ? 0.5 : 1,
            backgroundColor: '#d16928', color: 'white', borderRadius: '4px', fontWeight: 'bold'
          }}>
            Select Multiple Files (.cpp)
            <input type="file" multiple accept=".cpp" disabled={isProcessing} onChange={handleBatchUpload} style={{ display: 'none' }} />
          </label>

          <label style={{
            display: 'inline-block', padding: '12px 24px', fontSize: '16px',
            cursor: isProcessing ? 'not-allowed' : 'pointer',
            opacity: isProcessing ? 0.5 : 1,
            backgroundColor: '#6f42c1', color: 'white', borderRadius: '4px', fontWeight: 'bold'
          }}>
            📦 Upload Contest Archive (.zip)
            <input type="file" accept=".zip" disabled={isProcessing} onChange={handleZipUpload} style={{ display: 'none' }} />
          </label>
        </div>

        {/* Live Progress Bar & Lock Banner */}
        {isProcessing && (
          <div style={{ maxWidth: '520px', margin: '24px auto 0', backgroundColor: '#252526', padding: '18px', borderRadius: '8px', border: '1px solid #0e639c' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '14px' }}>
              <span style={{ color: '#4fc1ff', fontWeight: 'bold' }}>{jobMessage}</span>
              <span style={{ fontWeight: 'bold' }}>{jobProgress}%</span>
            </div>
            <div style={{ width: '100%', height: '12px', backgroundColor: '#1e1e1e', borderRadius: '6px', overflow: 'hidden', border: '1px solid #333' }}>
              <div style={{
                width: `${jobProgress}%`,
                height: '100%',
                backgroundColor: '#0e639c',
                transition: 'width 0.3s ease'
              }} />
            </div>
            <p style={{ margin: '10px 0 0', fontSize: '12px', color: '#aaa' }}>
              Other scan actions are paused until this analysis completes.
            </p>
          </div>
        )}

        {jobError && (
            <div style={{ maxWidth: '520px', margin: '15px auto 0', backgroundColor: '#3b1d1d', color: '#f14c4c', padding: '12px 16px', borderRadius: '6px', border: '1px solid #f14c4c', fontSize: '14px' }}>
              {jobError}
            </div>
        )}
      </div>

      {/* Active Batch Results Panel */}
      {batchResults && (
        <div style={{ backgroundColor: '#252526', padding: '20px', borderRadius: '8px', border: '1px solid #333', marginTop: '25px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ color: '#f14c4c', margin: 0 }}>
                Found {batchResults.suspicious_pairs.length} Suspicious Pairs
                {hasClusters && ` across ${batchResults.clusters.length} Plagiarism Rings`} (≥ {threshold}%)
              </h3>
              <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#89d185' }}>
                Possible pairs: {batchResults.total_comparisons_made.toLocaleString()}
                {batchResults.candidates_verified !== undefined && (
                  <> | Verified after pruning: <strong>{batchResults.candidates_verified.toLocaleString()}</strong></>
                )}
                {' '}| Boilerplate subtrees ignored: <strong>{batchResults.boilerplate_subtrees_ignored}</strong>
              </p>
            </div>

            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              {hasClusters && (
                <div style={{ display: 'flex', border: '1px solid #444', borderRadius: '4px', overflow: 'hidden' }}>
                  <button
                    onClick={() => setViewMode('clusters')}
                    style={{
                      padding: '7px 12px', cursor: 'pointer', border: 'none', fontWeight: 'bold',
                      backgroundColor: viewMode === 'clusters' ? '#0e639c' : '#1e1e1e', color: 'white'
                    }}>
                    🔗 Rings ({batchResults.clusters.length})
                  </button>
                  <button
                    onClick={() => setViewMode('pairs')}
                    style={{
                      padding: '7px 12px', cursor: 'pointer', border: 'none', fontWeight: 'bold',
                      backgroundColor: viewMode === 'pairs' ? '#0e639c' : '#1e1e1e', color: 'white'
                    }}>
                    📋 All Pairs ({batchResults.suspicious_pairs.length})
                  </button>
                </div>
              )}

              {batchResults.suspicious_pairs.length > 0 && (
                <button
                  onClick={downloadCSV}
                  style={{ padding: '8px 16px', cursor: 'pointer', backgroundColor: '#238636', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>
                  ⬇️ Download CSV
                </button>
              )}
            </div>
          </div>

          {batchResults.suspicious_pairs.length === 0 ? (
            <p style={{ textAlign: 'center', color: '#89d185' }}>No suspicious activity detected above {threshold}%.</p>
          ) : viewMode === 'clusters' && hasClusters ? (
            /* DSU Transitive Cluster Cards */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {batchResults.clusters.map((cluster) => {
                const isOpen = !!expandedClusters[cluster.cluster_id];
                return (
                  <div key={cluster.cluster_id} style={{ backgroundColor: '#1e1e1e', border: '1px solid #3c3c3c', borderRadius: '6px', overflow: 'hidden' }}>
                    <div
                      onClick={() => toggleCluster(cluster.cluster_id)}
                      style={{ padding: '14px 16px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                      <div>
                        <span style={{ fontWeight: 'bold', color: '#f14c4c', marginRight: '10px' }}>
                          {isOpen ? '▼' : '▶'} Ring #{cluster.cluster_id}
                        </span>
                        <span style={{ backgroundColor: '#3a3d41', padding: '3px 8px', borderRadius: '12px', fontSize: '12px', marginRight: '10px' }}>
                          {cluster.size} students
                        </span>
                        <span style={{ fontSize: '13px', color: '#aaa' }}>
                          {cluster.pairs.length} connection{cluster.pairs.length > 1 ? 's' : ''} | Max: <strong style={{ color: '#f14c4c' }}>{cluster.max_similarity}%</strong> | Avg: <strong>{cluster.avg_similarity}%</strong>
                          {cluster.density !== undefined && (
                            <> | Density: <strong style={{ color: cluster.is_loose_chain ? '#cca700' : '#89d185' }}>{cluster.density}%</strong></>
                          )}
                        </span>
                        {cluster.is_loose_chain && (
                          <span style={{ marginLeft: '10px', backgroundColor: '#5c4600', color: '#ffcc00', border: '1px solid #cca700', padding: '2px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 'bold' }}>
                            ⚠️ Possible Chain
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        {cluster.members.map(member => (
                          <span key={member} style={{ backgroundColor: '#2d2d30', border: '1px solid #444', padding: '2px 8px', borderRadius: '4px', fontSize: '12px', color: '#9cdcfe' }}>
                            {member}
                          </span>
                        ))}
                      </div>
                    </div>

                    {isOpen && (
                      <div style={{ borderTop: '1px solid #333', padding: '10px 16px', backgroundColor: '#252526' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                          <thead>
                            <tr style={{ borderBottom: '1px solid #444', textAlign: 'left', fontSize: '13px', color: '#aaa' }}>
                              <th style={{ padding: '8px' }}>Student 1</th>
                              <th style={{ padding: '8px' }}>Student 2</th>
                              <th style={{ padding: '8px' }}>Similarity</th>
                              <th style={{ padding: '8px' }}>Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {cluster.pairs.map((pair, idx) => (
                              <tr key={idx} style={{ borderBottom: '1px solid #333' }}>
                                <td style={{ padding: '8px' }}>{pair.student_1}</td>
                                <td style={{ padding: '8px' }}>{pair.student_2}</td>
                                <td style={{ padding: '8px', color: '#f14c4c', fontWeight: 'bold' }}>{pair.similarity_score}%</td>
                                <td style={{ padding: '8px' }}>
                                  <button
                                    onClick={() => loadPairIntoEditors(pair)}
                                    style={{ padding: '5px 10px', cursor: 'pointer', backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '3px', fontWeight: 'bold' }}>
                                    🔍 View Code
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            /* Flat Flagged Pairs Table */
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #444', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Student 1</th>
                  <th style={{ padding: '10px' }}>Student 2</th>
                  <th style={{ padding: '10px' }}>Weighted Similarity</th>
                  <th style={{ padding: '10px' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {batchResults.suspicious_pairs.map((pair, index) => (
                  <tr key={index} style={{ borderBottom: '1px solid #333' }}>
                    <td style={{ padding: '10px' }}>{pair.student_1}</td>
                    <td style={{ padding: '10px' }}>{pair.student_2}</td>
                    <td style={{ padding: '10px', color: '#f14c4c', fontWeight: 'bold' }}>{pair.similarity_score}%</td>
                    <td style={{ padding: '10px' }}>
                      <button
                        onClick={() => loadPairIntoEditors(pair)}
                        style={{ padding: '6px 12px', cursor: 'pointer', backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '3px', fontWeight: 'bold' }}>
                        🔍 View Code
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Saved Scan History Panel */}
      {token && (
        <div style={{ backgroundColor: '#252526', padding: '20px', borderRadius: '8px', border: '1px solid #333', marginTop: '30px' }}>
          <h3 style={{ marginTop: 0 }}>Saved Scan History</h3>
          {history.length === 0 ? (
            <p style={{ color: '#888', marginBottom: 0 }}>No saved scans yet. Run a batch or ZIP scan while logged in to save it automatically.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #444', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Scan Name</th>
                  <th style={{ padding: '10px' }}>Threshold</th>
                  <th style={{ padding: '10px' }}>Flagged</th>
                  <th style={{ padding: '10px' }}>Date</th>
                  <th style={{ padding: '10px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {history.map((item) => (
                  <tr key={item.id} style={{ borderBottom: '1px solid #333' }}>
                    <td style={{ padding: '10px' }}>{item.scan_name}</td>
                    <td style={{ padding: '10px' }}>{item.threshold}%</td>
                    <td style={{ padding: '10px', color: item.flagged_count > 0 ? '#f14c4c' : '#89d185', fontWeight: 'bold' }}>
                      {item.flagged_count}
                    </td>
                    <td style={{ padding: '10px', fontSize: '13px', color: '#aaa' }}>
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td style={{ padding: '10px', display: 'flex', gap: '8px' }}>
                      <button
                        disabled={isProcessing}
                        onClick={() => handleLoadHistoryScan(item.id, item.threshold)}
                        style={{ padding: '5px 10px', cursor: isProcessing ? 'not-allowed' : 'pointer', opacity: isProcessing ? 0.5 : 1, backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '3px' }}>
                        Load
                      </button>
                      <button
                        disabled={isProcessing}
                        onClick={() => handleDeleteHistoryScan(item.id)}
                        style={{ padding: '5px 10px', cursor: isProcessing ? 'not-allowed' : 'pointer', opacity: isProcessing ? 0.5 : 1, backgroundColor: '#a1260d', color: 'white', border: 'none', borderRadius: '3px' }}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
