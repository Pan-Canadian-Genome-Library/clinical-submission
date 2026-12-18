/*
 * Copyright (c) 2025 The Ontario Institute for Cancer Research. All rights reserved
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

import HeaderPCGL from '@/components/Header';
import '../styles/App.css';
import {
	DictionaryStaticDataProvider,
	DictionaryTableStateProvider,
	DictionaryTableViewer,
	sortDictionariesByVersion,
	type StaticDictionaryProviderProps,
} from '@overture-stack/lectern-ui';
import { useEffect, useState } from 'react';
import Footer from '@/components/Footer';
import TemplatesDownloadButton from '@/components/TemplatesDownloadButton';

type Dictionaries = StaticDictionaryProviderProps['staticDictionaries'];

// Only the latest dictionary version is displayed, so the version switcher is not shown.
const fetchDictionaries = async (params: Record<string, string>, signal: AbortSignal): Promise<Dictionaries> => {
	const response = await fetch(`${__API_PROXY_PATH__}/dictionaries?${new URLSearchParams(params)}`, { signal });
	if (!response.ok) {
		throw new Error(`Failed to fetch dictionary (HTTP ${response.status})`);
	}
	return response.json();
};

const fetchLatestDictionary = async (signal: AbortSignal): Promise<Dictionaries> => {
	const name = __BASE_DICTIONARY_SCHEMA__;
	const [latest] = sortDictionariesByVersion(await fetchDictionaries({ name }, signal));
	if (!latest) {
		throw new Error(`Dictionary ${name} not found`);
	}
	const [dictionary] = await fetchDictionaries({ name, version: latest.version }, signal);
	if (!dictionary) {
		throw new Error(`Dictionary ${name} version ${latest.version} not found`);
	}
	return [dictionary];
};

function Home() {
	const [dictionaries, setDictionaries] = useState<Dictionaries>();
	const [error, setError] = useState<string>();

	useEffect(() => {
		const controller = new AbortController();
		fetchLatestDictionary(controller.signal)
			.then(setDictionaries)
			.catch((e: unknown) => {
				if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
			});
		return () => controller.abort();
	}, []);

	return (
		<div className="container">
			<HeaderPCGL />
			<main className="wrapper">
				{error && <p role="alert">{error}</p>}
				{dictionaries && (
					<DictionaryStaticDataProvider staticDictionaries={dictionaries}>
						<DictionaryTableStateProvider>
							<TemplatesDownloadButton />
							<DictionaryTableViewer />
						</DictionaryTableStateProvider>
					</DictionaryStaticDataProvider>
				)}
			</main>
			<Footer />
		</div>
	);
}

export default Home;
