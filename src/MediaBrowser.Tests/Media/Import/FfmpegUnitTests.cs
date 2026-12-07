using Microsoft.Extensions.Logging.Abstractions;

namespace MediaBrowser.Media.Import;

public class FfmpegUnitTests
{
    static byte[] Atom(string type, int payloadSize = 0)
    {
        var bytes = new byte[8 + payloadSize];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(bytes, (uint)bytes.Length);
        Encoding.ASCII.GetBytes(type).CopyTo(bytes, 4);
        return bytes;
    }

    static byte[] LargeAtom(string type, int payloadSize)
    {
        var bytes = new byte[16 + payloadSize];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(bytes, 1);
        Encoding.ASCII.GetBytes(type).CopyTo(bytes, 4);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt64BigEndian(bytes.AsSpan(8), (ulong)bytes.Length);
        return bytes;
    }

    async static Task<bool?> Scan(params byte[][] atoms)
    {
        using var stream = new MemoryStream(atoms.SelectMany(it => it).ToArray());
        return await Ffmpeg.IsMoovAtEnd(stream);
    }

    [Test(Description = "moov after mdat is reported as at the end")]
    public async Task MoovAfterMdat() =>
        (await Scan(Atom("ftyp", 16), Atom("free"), Atom("mdat", 100), Atom("moov", 20)))
            .ShouldBe(true, "moov follows mdat so the index is at the end of the file");

    [Test(Description = "moov before mdat is reported as fast start")]
    public async Task MoovBeforeMdat() =>
        (await Scan(Atom("ftyp", 16), Atom("moov", 20), Atom("mdat", 100)))
            .ShouldBe(false, "moov precedes mdat so the file is fast start");

    [Test(Description = "64-bit largesize atoms are skipped correctly")]
    public async Task LargeSizeMdat() =>
        (await Scan(Atom("ftyp", 16), LargeAtom("mdat", 100), Atom("moov", 20)))
            .ShouldBe(true, "the largesize mdat should be skipped to find moov after it");

    [Test(Description = "A size 0 mdat extends to end of file so moov is never found")]
    public async Task SizeZeroMdat()
    {
        var mdat = Atom("mdat", 100);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(mdat, 0);
        (await Scan(Atom("ftyp", 16), mdat)).ShouldBeNull("no moov atom exists so the result is unknown");
    }

    [Test(Description = "Files without a moov atom or with corrupt headers are unknown")]
    public async Task Unknown()
    {
        (await Scan(Atom("ftyp", 16), Atom("mdat", 100))).ShouldBeNull("no moov atom exists");
        (await Scan(Atom("ftyp", 16), [0, 0, 0, 4, (byte)'b', (byte)'a', (byte)'d', (byte)'!'], Atom("moov"))).ShouldBeNull("a corrupt atom size stops the scan");
        (await Scan()).ShouldBeNull("an empty file has no atoms");
    }

    static string TestDirectory()
    {
        var directory = Path.Combine(Path.GetTempPath(), "MediaBrowserTests", nameof(FfmpegUnitTests));
        Directory.CreateDirectory(directory);
        return directory;
    }

    static async Task Remux(string input, string output, params string[] args)
    {
        using var ffmpeg = Process.Start("ffmpeg", ["-y", "-v", "quiet", "-i", input, .. args, "-c", "copy", output])!;
        await ffmpeg.WaitForExitAsync();
        ffmpeg.ExitCode.ShouldBe(0, $"ffmpeg should remux {input} to {output}");
    }

    static Ffmpeg CreateSut()
    {
        var config = new ConfigurationManager();
        config.AddInMemoryCollection(new Dictionary<string, string?>
        {
            {"media:importExtensions:mp4:order", "1"},
            {"media:importExtensions:mp4:mime", "video/mp4"},
            {"media:importExtensions:mp4:ext", "mp4"}
        });
        return new Ffmpeg(NullLogger<Ffmpeg>.Instance, new(config));
    }

    [Test(Description = "GetMediaInfo fails if the moov atom is at the end of the file and accepts fast start files")]
    public async Task GetMediaInfoFailsIfMoovPositionIsInvalid()
    {
        var directory = TestDirectory();
        var original = Path.Combine(directory, "video.mp4");
        var moovAtEnd = Path.Combine(directory, "video-moov-at-end.mp4");
        var fastStart = Path.Combine(directory, "video-faststart.mp4");
        await Files.Mp4(original);
        await Remux(original, moovAtEnd);
        await Remux(original, fastStart, "-movflags", "+faststart");

        (await Ffmpeg.IsMoovAtEnd(moovAtEnd)).ShouldBe(true, "ffmpeg writes moov after mdat by default");
        (await Ffmpeg.IsMoovAtEnd(fastStart)).ShouldBe(false, "+faststart moves moov before mdat");

        var sut = CreateSut();

        var moovAtEndInfo = await sut.GetMediaInfo(moovAtEnd);
        moovAtEndInfo.ShouldBeNull("iOS cannot stream a file with moov after mdat");

        var fastStartInfo = await sut.GetMediaInfo(fastStart);
        fastStartInfo.ShouldNotBeNull("a fast start file is playable on iOS");
    }

    [Test(Description = "GetMediaInfo accepts a video with 2 streams and rejects a video with more than 2 streams")]
    public async Task GetMediaInfoFailsIfVideoHasMoreThanTwoStreams()
    {
        var directory = TestDirectory();
        var original = Path.Combine(directory, "video-streams.mp4");
        var extraStreams = Path.Combine(directory, "video-extra-streams.mp4");
        await Files.Mp4(original);
        await Remux(original, extraStreams, "-map", "0:v", "-map", "0:a", "-map", "0:a");

        var sut = CreateSut();

        var originalInfo = await sut.GetMediaInfo(original);
        originalInfo.ShouldNotBeNull("a video with only h264 video and aac audio streams is supported");
        originalInfo.Value.response.Streams!.Count.ShouldBe(2, "the test video has one video and one audio stream");
        originalInfo.Value.mime.ShouldBe("video/mp4", "the mime type should come from the mp4 import extension");

        var extraStreamsInfo = await sut.GetMediaInfo(extraStreams);
        extraStreamsInfo.ShouldBeNull("a video with a second audio stream has 3 streams, which iOS cannot play");
    }

    static FfprobeResponse Probe(params Stream[] streams) => new() {Streams = streams, Format = null};

    [Test(Description = "An iOS compatible H.264 stream is copied and AAC audio is copied")]
    public void BuildReencodeArgumentsCopiesCompatibleStreams()
    {
        var args = string.Join(' ', Ffmpeg.BuildReencodeArguments(Probe(
            new() {CodecType = "video", CodecName = "h264", Level = 41, PixFmt = "yuv420p", Width = 1920, Height = 1080},
            new() {CodecType = "audio", CodecName = "aac"}), "in.mov", "out.mp4"));

        args.ShouldContain("-c:v copy", customMessage: "level 4.1 yuv420p H.264 plays on iOS so it does not need to be re-encoded");
        args.ShouldContain("-c:a copy", customMessage: "AAC audio plays on iOS");
        args.ShouldContain("-map 0:V:0 -map 0:a:0?", customMessage: "only the first video and audio streams are kept");
        args.ShouldContain("-map_chapters -1", customMessage: "chapters are written as an extra text stream in mp4");
        args.ShouldContain("-movflags +faststart", customMessage: "the moov atom must be at the start of the file for iOS");
        args.ShouldEndWith("-f mp4 out.mp4", customMessage: "the output is always mp4");
    }

    [Test(Description = "H.264 level 6.0+, non 4:2:0 or non H.264 video is re-encoded, and non AAC audio is re-encoded")]
    public void BuildReencodeArgumentsReencodesIncompatibleStreams()
    {
        foreach (var video in (Stream[])
                 [
                     new() {CodecType = "video", CodecName = "h264", Level = 60, PixFmt = "yuv420p", Width = 1920, Height = 1080},
                     new() {CodecType = "video", CodecName = "h264", Level = 31, PixFmt = "yuv444p", Width = 1280, Height = 720},
                     new() {CodecType = "video", CodecName = "vp9", PixFmt = "yuv420p", Width = 1280, Height = 720}
                 ])
        {
            var args = string.Join(' ', Ffmpeg.BuildReencodeArguments(Probe(video, new() {CodecType = "audio", CodecName = "opus"}), "in", "out.mp4"));

            args.ShouldContain("-c:v libx264", customMessage: $"{video.CodecName} level {video.Level} {video.PixFmt} must be re-encoded to H.264");
            args.ShouldContain("-pix_fmt yuv420p", customMessage: "iOS needs 8-bit 4:2:0 H.264");
            args.ShouldNotContain("-vf", customMessage: "the size is already even and within 4K, so no scaling is needed");
            args.ShouldContain("-c:a aac", customMessage: "opus audio must be re-encoded to AAC");
        }
    }

    [Test(Description = "Re-encoded video is scaled down to fit in 4K and to even dimensions")]
    public void GetReencodeSize()
    {
        Ffmpeg.GetReencodeSize(7680, 4320).ShouldBe((3840, 2160), "8K is scaled down to 4K");
        Ffmpeg.GetReencodeSize(4320, 7680).ShouldBe((2160, 3840), "portrait 8K is scaled down to the same area");
        Ffmpeg.GetReencodeSize(1921, 1081).ShouldBe((1920, 1080), "odd sizes are rounded down to even");
        Ffmpeg.GetReencodeSize(null, 1080).ShouldBe((null, null), "an unknown size cannot be computed");

        string.Join(' ', Ffmpeg.BuildReencodeArguments(Probe(
                new Stream {CodecType = "video", CodecName = "h264", Level = 62, PixFmt = "yuv420p", Width = 7680, Height = 4320}), "in", "out.mp4"))
            .ShouldContain("-vf scale=3840:2160", customMessage: "8K video must be scaled down so the H.264 level stays below 6.0");
    }

    [Test(Description = "Reencode turns a file iOS cannot play (moov at the end, extra streams) into one GetMediaInfo accepts")]
    public async Task ReencodeFixesUnsupportedFile()
    {
        var directory = TestDirectory();
        var original = Path.Combine(directory, "reencode-original.mp4");
        var broken = Path.Combine(directory, "reencode-broken.mp4");
        var fixedFile = Path.Combine(directory, "reencode-fixed.mp4");
        await Files.Mp4(original);
        await Remux(original, broken, "-map", "0:v", "-map", "0:a", "-map", "0:a");
        File.Delete(fixedFile);

        var sut = CreateSut();
        (await sut.GetMediaInfo(broken)).ShouldBeNull("the broken file has moov at the end and 3 streams");

        var probe = await Process.Start(new ProcessStartInfo("ffprobe", ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", broken])
        {
            RedirectStandardOutput = true
        })!.StandardOutput.ReadToEndAsync();
        var source = System.Text.Json.JsonSerializer.Deserialize<FfprobeResponse>(probe).ShouldNotBeNull();

        var progress = new List<double>();
        await sut.Reencode(broken, fixedFile, source, 1, progress.Add);

        progress.ShouldNotBeEmpty("ffmpeg reports progress while it runs");
        progress.ShouldAllBe(it => it >= 0 && it <= 1, "progress is a fraction of the duration");

        var info = await sut.GetMediaInfo(fixedFile);
        info.ShouldNotBeNull("the re-encoded file must be playable on iOS");
        info.Value.response.Streams!.Count.ShouldBe(2, "only one video and one audio stream are kept");
        (await Ffmpeg.IsMoovAtEnd(fixedFile)).ShouldBe(false, "the re-encoded file is fast start");
    }

    [Test(Description = "Reencode reports ffmpeg's error when it fails")]
    public async Task ReencodeFailure()
    {
        var directory = TestDirectory();
        var sut = CreateSut();

        var error = await Should.ThrowAsync<FfmpegException>(() => sut.Reencode(Path.Combine(directory, "missing.mp4"),
            Path.Combine(directory, "missing-out.mp4"), Probe(), null));
        error.Message.ShouldContain("ffmpeg exited with code", customMessage: "the error explains that ffmpeg failed");
    }
}
