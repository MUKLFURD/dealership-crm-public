FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04
ENV DEBIAN_FRONTEND=noninteractive PYTHONUNBUFFERED=1 PATH="/venv/bin:${PATH}"
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git libportaudio2 libsndfile1 python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /venv
# Newer versions of torch cannot load the part that notices when someone talks (Silero VAD).
RUN pip install --no-cache-dir speech-to-speech==1.1.0 torch==2.11.0 torchaudio==2.11.0
RUN python -c "import nltk; assert nltk.download('punkt_tab') and nltk.download('averaged_perceptron_tagger_eng')"
