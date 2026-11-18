import { useState, useRef } from 'react';
import Editor from '@monaco-editor/react';

function App() {
  const [code1, setCode1] = useState('// Click a flagged pair below to review their code here.\n');
  const [code2, setCode2] = useState('// Click a flagged pair below to review their code here.\n');
  const [singleResult, setSingleResult] = useState(null);

  const [batchResults, setBatchResults] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [fileCache, setFileCache] = useState({});
  
  // NEW: Dynamic similarity threshold state (defaults to 80%)
  const [threshold, setThreshold] = useState(80);

  const editor1Ref = useRef(null);
  const editor2Ref = useRef(null);
  const decorations1Ref = useRef(null);
  const decorations2Ref = useRef(null);

  const handleEditor1Mount = (editor) => {
    editor1Ref.current = editor;
    decorations1Ref.current = editor.createDecorationsCollection([]);
  };

  const handleEditor2Mount = (editor) => {
    editor2Ref.current = editor;
    decorations2Ref.current = editor.createDecorationsCollection([]);
  };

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
    try {
      const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';
      const response = await fetch(`${API_BASE}/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_code_1: code1, source_code_2: code2 })
      });
      const data = await response.json();
      setSingleResult(data);
      applyHighlights(data.shared_blocks_1, data.shared_blocks_2);
    } catch (error) {
      alert("Failed to connect to backend!");
    }
  };

  const handleBatchUpload = async (event) => {
    const files = Array.from(event.target.files);
    if (files.length < 2) {
      alert("Please select at least 2 files.");
      return;
    }

    setIsProcessing(true);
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

    const newCache = {};
    parsedFiles.forEach(f => newCache[f.filename] = f.source_code);
    setFileCache(newCache);

    try {
      const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';
      const response = await fetch(`${API_BASE}/compare-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // NEW: Send the selected threshold along with the files
        body: JSON.stringify({ files: parsedFiles, threshold: Number(threshold) })
      });
      
      if (!response.ok) throw new Error("Backend crashed");
      
      const data = await response.json();
      setBatchResults(data);
    } catch (error) {
      alert("Batch processing failed!");
    } finally {
      setIsProcessing(false);
      // Reset input so you can re-upload the same files after moving the slider
      event.target.value = null;
    }
  };

  const handleZipUpload = async (event) => {
    const file = event.target.files[0];
    if (!file) return;

    setIsProcessing(true);
    setBatchResults(null);
    applyHighlights([], []);

    const formData = new FormData();
    formData.append("file", file);
    formData.append("threshold", threshold);

    try {
      const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';
      const response = await fetch(`${API_BASE}/compare-zip`, {
        method: 'POST',
        body: formData // Do NOT set Content-Type manually; browser sets multipart boundary
      });

      const data = await response.json();
      if (!response.ok) {
        alert(data.detail || "ZIP processing failed!");
        return;
      }

      setFileCache(data.files_content || {});
      setBatchResults(data);
    } catch (error) {
      alert("Failed to upload ZIP to backend!");
    } finally {
      setIsProcessing(false);
      event.target.value = null;
    }
  };

  const loadPairIntoEditors = (pair) => {
    setCode1(fileCache[pair.student_1] || '// Code not found');
    setCode2(fileCache[pair.student_2] || '// Code not found');
    window.scrollTo({ top: 0, behavior: 'smooth' }); 
    applyHighlights(pair.shared_blocks_1, pair.shared_blocks_2);
  };

  const downloadCSV = () => {
    if (!batchResults || batchResults.suspicious_pairs.length === 0) return;
    let csvContent = "Student 1,Student 2,Similarity Score (%)\n";
    batchResults.suspicious_pairs.forEach(pair => {
      csvContent += `${pair.student_1},${pair.student_2},${pair.similarity_score}\n`;
    });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", "anti_cheat_report.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif', backgroundColor: '#1e1e1e', color: '#d4d4d4', minHeight: '100vh' }}>
      <style>{`
        .moss-highlight {
          background-color: rgba(241, 76, 76, 0.3) !important;
        }
      `}</style>

      <h1 style={{ textAlign: 'center', marginBottom: '20px' }}>AST Anti-Cheat Engine</h1>
      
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
        <button onClick={handleSingleCompare} style={{ padding: '10px 20px', fontSize: '16px', cursor: 'pointer', backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '4px' }}>
          Compare Pair
        </button>
      </div>

      {singleResult && (
        <div style={{ backgroundColor: '#252526', padding: '15px', borderRadius: '8px', border: '1px solid #333', textAlign: 'center', marginBottom: '40px' }}>
          <h3 style={{ color: singleResult.similarity_score >= threshold ? '#f14c4c' : '#89d185' }}>
            Pair Similarity: {singleResult.similarity_score}%
          </h3>
        </div>
      )}

      <hr style={{ borderColor: '#333', margin: '40px 0' }} />
      
      <div style={{ textAlign: 'center' }}>
        <h2>Batch Contest Analysis</h2>

        {/* NEW: Similarity Threshold Slider */}
        <div style={{ margin: '15px auto 25px', maxWidth: '400px', backgroundColor: '#252526', padding: '15px', borderRadius: '8px', border: '1px solid #333' }}>
          <label style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
            Flag Similarity Threshold: <span style={{ color: '#f14c4c' }}>{threshold}%</span>
          </label>
          <input 
            type="range" 
            min="50" 
            max="100" 
            value={threshold} 
            onChange={(e) => setThreshold(e.target.value)}
            style={{ width: '100%', cursor: 'pointer' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#888', marginTop: '4px' }}>
            <span>50% (Strict)</span>
            <span>80% (Default)</span>
            <span>100% (Exact)</span>
          </div>
        </div>

        <label style={{ display: 'inline-block', padding: '12px 30px', fontSize: '18px', cursor: 'pointer', backgroundColor: '#d16928', color: 'white', borderRadius: '4px', fontWeight: 'bold' }}>
          Select Contest Submissions (.cpp)
          <input type="file" multiple accept=".cpp" onChange={handleBatchUpload} style={{ display: 'none' }} />
        </label>
        {isProcessing && <p style={{ color: '#0e639c', marginTop: '15px' }}>Scanning AST logic for all files... this may take a moment.</p>}
      </div>

       <div style={{ display: 'flex', justifyContent: 'center', gap: '15px', flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-block', padding: '12px 24px', fontSize: '16px', cursor: 'pointer', backgroundColor: '#d16928', color: 'white', borderRadius: '4px', fontWeight: 'bold' }}>
            Select Multiple Files (.cpp)
            <input type="file" multiple accept=".cpp" onChange={handleBatchUpload} style={{ display: 'none' }} />
          </label>

          <label style={{ display: 'inline-block', padding: '12px 24px', fontSize: '16px', cursor: 'pointer', backgroundColor: '#6f42c1', color: 'white', borderRadius: '4px', fontWeight: 'bold' }}>
            📦 Upload Contest Archive (.zip)
            <input type="file" accept=".zip" onChange={handleZipUpload} style={{ display: 'none' }} />
          </label>
        </div>

      {batchResults && (
        <div style={{ backgroundColor: '#252526', padding: '20px', borderRadius: '8px', border: '1px solid #333', marginTop: '20px' }}>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h3 style={{ color: '#f14c4c', margin: 0 }}>
                Found {batchResults.suspicious_pairs.length} Suspicious Pairs (≥ {threshold}%)
              </h3>
              {/* NEW: Boilerplate Stats Display */}
              <p style={{ margin: '5px 0 0', fontSize: '13px', color: '#89d185' }}>
                Total checks: {batchResults.total_comparisons_made} | Auto-ignored boilerplate subtrees: <strong>{batchResults.boilerplate_subtrees_ignored}</strong>
              </p>
            </div>
            
            {batchResults.suspicious_pairs.length > 0 && (
              <button 
                onClick={downloadCSV}
                style={{ padding: '8px 16px', cursor: 'pointer', backgroundColor: '#238636', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>
                ⬇️ Download CSV Report
              </button>
            )}
          </div>
          
          {batchResults.suspicious_pairs.length > 0 ? (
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
          ) : (
            <p style={{ textAlign: 'center', color: '#89d185' }}>No suspicious activity detected above {threshold}%.</p>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
