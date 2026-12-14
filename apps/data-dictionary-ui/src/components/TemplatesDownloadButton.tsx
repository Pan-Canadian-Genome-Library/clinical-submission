/*
 * Copyright (c) 2026 The Ontario Institute for Cancer Research. All rights reserved
 *
 * This program and the accompanying materials are made available under the terms of
 * the GNU Affero General Public License v3.0. You should have received a copy of the
 * GNU Affero General Public License along with this program.
 *  If not, see <http://www.gnu.org/licenses/>.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
 * EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES
 * OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT
 * SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
 * TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS;
 * OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
 * IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN
 * ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import { useDictionaryTableState, useThemeContext } from '@overture-stack/lectern-ui';
import { useState } from 'react';

/**
 * Downloads the submission templates (zip of TSVs) for the dictionary version currently displayed.
 *
 * Stands in for lectern-ui's own toolbar button, which only renders when the data provider
 * supplies a Lectern URL (not the case with the static provider). Must be rendered inside a
 * `DictionaryTableStateProvider`.
 */
const TemplatesDownloadButton = () => {
	const { selectedDictionary } = useDictionaryTableState();
	const { icons } = useThemeContext();
	const { FileDownload } = icons;
	const [isDownloading, setIsDownloading] = useState(false);
	const [failed, setFailed] = useState(false);

	if (!selectedDictionary?.name || !selectedDictionary.version) {
		return null;
	}
	const { name, version } = selectedDictionary;

	const download = async () => {
		setIsDownloading(true);
		setFailed(false);
		try {
			const params = new URLSearchParams({ name, version, fileType: 'tsv' });
			const response = await fetch(`${__API_PROXY_PATH__}/dictionaries/template/download?${params}`);
			if (!response.ok) {
				throw new Error(`Failed with status ${response.status}`);
			}
			const url = URL.createObjectURL(await response.blob());
			const link = document.createElement('a');
			link.href = url;
			link.download = `${name}_${version}_templates.zip`;
			document.body.appendChild(link);
			link.click();
			document.body.removeChild(link);
			URL.revokeObjectURL(url);
		} catch (error) {
			console.error('Error downloading submission templates:', error);
			setFailed(true);
		} finally {
			setIsDownloading(false);
		}
	};

	return (
		<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, padding: '12px 0' }}>
			{failed && <span role="alert">Download failed. Please try again.</span>}
			<button
				type="button"
				onClick={download}
				disabled={isDownloading}
				className="toolbar-button"
			>
				<FileDownload width={16} height={16} />
				{isDownloading ? 'Downloading…' : 'Submission Templates'}
			</button>
		</div>
	);
};

export default TemplatesDownloadButton;
