namespace MediaBrowser.Media;

public class ReencodeTests
{
    static async Task<(MediaBrowserWebApplicationFactory Factory, HttpClient Client, MediaClient MediaClient)> Start(double? ttlMinutes = null)
    {
        var factory = new MediaBrowserWebApplicationFactory(timeout: TimeSpan.FromMinutes(2));
        if (ttlMinutes != null)
        {
            factory.ConfigurationFiles.Add(new()
            {
                {"media", new JsonObject {{"reencodeTtlMinutes", ttlMinutes}}}
            });
        }

        await factory.StartServerAsync();

        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", factory.GetJwtForTestUser());
        return (factory, client, new(client));
    }

    static async Task<MediaReadModel> Import(MediaBrowserWebApplicationFactory factory, HttpClient client, string fileName, Func<string, Task> createFile, ImportMediaRequest request)
    {
        var mediaConfig = factory.Services.GetRequiredService<MediaConfig>();
        await createFile(Path.Combine(mediaConfig.ImportDirectory!, fileName));

        using var response = await new ImportClient(client).Import(fileName, request);
        await response.EnsureSuccessStatusCode();
        return response.Content.ShouldNotBeNull();
    }

    static async Task<ReencodeStatus> WaitForReencode(MediaClient mediaClient, Guid id, CancellationToken cancellationToken)
    {
        while (true)
        {
            using var response = await mediaClient.GetReencodeStatus(id);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, "the status of a started re-encode is kept until it expires");
            var status = response.Content.ShouldNotBeNull();
            if (status.State != ReencodeState.Running)
            {
                return status;
            }
            await Task.Delay(100, cancellationToken);
        }
    }

    [Test(Description = "Re-encoding a video replaces it and its chapters with clones for the new file, and safe deletes the old ones.")]
    public async Task ReencodeReplacesMedia()
    {
        var (factory, client, mediaClient) = await Start();
        await using var _ = factory;
        using var __ = client;
        var mediaConfig = factory.Services.GetRequiredService<MediaConfig>();

        var video = await Import(factory, client, "reencode.mp4", Files.Mp4, new()
        {
            Title = "video title",
            OriginalTitle = "original title",
            Description = "description",
            Cast = ["cast"],
            Directors = ["director"],
            Genres = ["genre"],
            Producers = ["producer"],
            Writers = ["writer"],
            UserStarRating = 4,
            Thumbnail = 0.5
        });
        var image = await Import(factory, client, "reencode.webp", Files.Image, new()
        {
            Title = "image", OriginalTitle = "", Description = "", Cast = [], Directors = [], Genres = [], Producers = [], Writers = []
        });

        using var chapterResponse = await mediaClient.AddChapter(video.Id, new()
        {
            Title = "chapter title",
            OriginalTitle = "chapter original title",
            Description = "chapter description",
            Cast = [],
            Directors = [],
            Genres = ["chapter genre"],
            Producers = [],
            Writers = [],
            Start = 0.25,
            Duration = 0.5,
            Thumbnail = 0.5
        });
        var chapter = chapterResponse.Content.ShouldNotBeNull("the chapter should be added");

        await NotFoundTests();
        async Task NotFoundTests()
        {
            using var reencode = await mediaClient.Reencode(Guid.NewGuid());
            reencode.StatusCode.ShouldBe(HttpStatusCode.NotFound, "a random media ID does not exist");

            using var status = await mediaClient.GetReencodeStatus(video.Id);
            status.StatusCode.ShouldBe(HttpStatusCode.NotFound, "the video has not been re-encoded yet");
        }

        await NotAcceptableTest(image.Id, "an image cannot be re-encoded");
        await NotAcceptableTest(chapter.Id, "a chapter shares its parent's file, so only the parent can be re-encoded");
        async Task NotAcceptableTest(Guid id, string message)
        {
            using var response = await mediaClient.Reencode(id);
            response.StatusCode.ShouldBe(HttpStatusCode.NotAcceptable, message);
        }

        ReencodeStatus started;
        using (var response = await mediaClient.Reencode(video.Id))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, "the re-encode runs in the background");
            started = response.Content.ShouldNotBeNull();
            started.MediaId.ShouldBe(video.Id, "the status is for the video");
            started.ExpiresOn.ShouldBe(started.StartedOn + mediaConfig.ReencodeTtl, "the re-encode expires after the configured TTL");
        }

        var status = await WaitForReencode(mediaClient, video.Id, factory.CancellationTokenSource.Token);
        status.State.ShouldBe(ReencodeState.Succeeded, status.Error);
        status.Progress.ShouldBe(1, "a finished re-encode is complete");
        var newId = status.NewMediaId.ShouldNotBeNull("a successful re-encode has the new media ID");
        newId.ShouldNotBe(video.Id, "the re-encoded file is added as new media");

        // The old media and its chapter are deleted, and their files are moved into the deleted directory
        using (var response = await mediaClient.Get(video.Id))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.NotFound, "the old media is deleted");
        }
        using (var response = await mediaClient.Get(chapter.Id))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.NotFound, "the old chapter is deleted");
        }
        foreach (var file in (string[])[$"{video.Md5}.mp4", $"{video.Md5}.nfo", $"{video.Md5}.jpg", $"{video.Md5}-fanart.jpg", $"{video.Md5}.{chapter.Id}.nfo", $"{video.Md5}.{chapter.Id}.jpg"])
        {
            File.Exists(Path.Combine(mediaConfig.DeletedDirectory, file)).ShouldBeTrue($"{file} should be safe deleted into the deleted directory");
            File.Exists(Path.Combine(mediaConfig.MediaDirectory, file)).ShouldBeFalse($"{file} should no longer be in the media directory");
        }

        // The new media is a clone of the old media for the new file
        MediaReadModel replacement;
        using (var response = await mediaClient.Get(newId))
        {
            replacement = response.Content.ShouldNotBeNull("the new media exists");
        }
        replacement.Md5.ShouldNotBe(video.Md5, "the file changed so its MD5 changed");
        replacement.Size.ShouldBe(new FileInfo(Path.Combine(mediaConfig.MediaDirectory, $"{replacement.Md5}.mp4")).Length, "the size is the new file's size");
        replacement.Ffprobe.ShouldNotBe(video.Ffprobe, "the ffprobe info is for the new file");
        replacement.Ffprobe.Streams.ShouldNotBeNull().ShouldContain(it => it.PixFmt == "yuv420p", "the yuv444p test video is re-encoded to yuv420p for iOS");
        replacement.Title.ShouldBe(video.Title, "metadata is cloned");
        replacement.OriginalTitle.ShouldBe(video.OriginalTitle, "metadata is cloned");
        replacement.Description.ShouldBe(video.Description, "metadata is cloned");
        replacement.UserStarRating.ShouldBe(video.UserStarRating, "metadata is cloned");
        replacement.CreatedOn.ShouldBe(video.CreatedOn, "the created date is kept so sorting does not change");
        replacement.Thumbnail.ShouldBe(video.Thumbnail, "the thumbnail position is cloned");
        replacement.Cast.ShouldBe(video.Cast, "tags are cloned");
        replacement.Directors.ShouldBe(video.Directors, "tags are cloned");
        replacement.Genres.ShouldBe(video.Genres, "tags are cloned");
        replacement.Producers.ShouldBe(video.Producers, "tags are cloned");
        replacement.Writers.ShouldBe(video.Writers, "tags are cloned");
        replacement.ThumbnailUrl.ShouldNotBeNull("the thumbnail is cloned");
        replacement.FanartThumbnailUrl.ShouldNotBeNull("the fanart thumbnail is cloned");
        (await Ffmpeg.IsMoovAtEnd(Path.Combine(mediaConfig.MediaDirectory, $"{replacement.Md5}.mp4"))).ShouldBe(false, "the new file is fast start");

        var nfo = factory.Services.GetRequiredService<Nfo>();
        nfo.Read(await File.ReadAllTextAsync(Path.Combine(mediaConfig.MediaDirectory, $"{replacement.Md5}.nfo"))).Id
            .ShouldBe(newId, "the NFO file is written for the new media");

        // The chapter is cloned with its thumbnail and NFO file
        using (var response = await mediaClient.Search(new() {Keywords = chapter.Title, Take = 10}))
        {
            var newChapter = response.Content.ShouldNotBeNull().Results.ShouldHaveSingleItem("the chapter is cloned");
            newChapter.Id.ShouldNotBe(chapter.Id, "the cloned chapter is a new record");
            newChapter.ParentId.ShouldBe(newId, "the cloned chapter belongs to the new media");
            newChapter.Md5.ShouldBe(replacement.Md5, "the chapter uses the new file");
            newChapter.Start.ShouldBe(chapter.Start, "the chapter start is kept");
            newChapter.Duration.ShouldBe(chapter.Duration, "the chapter duration is kept");
            newChapter.Description.ShouldBe(chapter.Description, "chapter metadata is cloned");
            newChapter.ThumbnailUrl.ShouldNotBeNull("the chapter thumbnail is cloned");
            File.Exists(Path.Combine(mediaConfig.MediaDirectory, $"{replacement.Md5}.{newChapter.Id}.nfo"))
                .ShouldBeTrue("the chapter NFO file is written");
        }

        // The old media is gone, so it cannot be re-encoded again
        using (var response = await mediaClient.Reencode(video.Id))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.NotFound, "the old media was deleted by the re-encode");
        }
    }

    static async Task<ReencodeStatus> WaitForImportReencode(ImportClient importClient, string name, CancellationToken cancellationToken)
    {
        while (true)
        {
            using var response = await importClient.GetReencodeStatus(name);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, "the status of a started re-encode is kept until it expires");
            var status = response.Content.ShouldNotBeNull();
            if (status.State != ReencodeState.Running)
            {
                return status;
            }
            await Task.Delay(100, cancellationToken);
        }
    }

    [Test(Description = "Re-encoding an import file writes <name>-re-encoded.mp4 into the import directory and safe deletes the original.")]
    public async Task ReencodeImportFile()
    {
        var (factory, client, _) = await Start();
        await using var _ = factory;
        using var __ = client;
        var mediaConfig = factory.Services.GetRequiredService<MediaConfig>();
        var importClient = new ImportClient(client);
        var cancellationToken = factory.CancellationTokenSource.Token;

        const string fileName = "import reencode.mp4";
        const string newFileName = "import reencode-re-encoded.mp4";
        var importFile = Path.Combine(mediaConfig.ImportDirectory!, fileName);
        var newImportFile = Path.Combine(mediaConfig.ImportDirectory!, newFileName);
        await Files.Mp4(importFile);
        await Files.Image(Path.Combine(mediaConfig.ImportDirectory!, "import reencode.webp"));

        using (var response = await importClient.Reencode("missing.mp4"))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.NotFound, "the file is not in the import directory");
        }
        using (var response = await importClient.Reencode("import reencode.webp"))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.NotAcceptable, "only videos can be re-encoded");
        }
        using (var response = await importClient.GetReencodeStatus(fileName))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.NotFound, "the file has not been re-encoded yet");
        }

        using (var response = await importClient.Reencode(fileName))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, "the re-encode runs in the background");
            var started = response.Content.ShouldNotBeNull();
            started.FileName.ShouldBe(fileName, "the status is for the import file");
            started.MediaId.ShouldBeNull("an import file is not media");
        }

        var status = await WaitForImportReencode(importClient, fileName, cancellationToken);
        status.State.ShouldBe(ReencodeState.Succeeded, status.Error);
        status.Progress.ShouldBe(1, "a finished re-encode is complete");
        status.NewFileName.ShouldBe(newFileName, "-re-encoded is appended to the file name");

        File.Exists(importFile).ShouldBeFalse("the original file is no longer in the import directory");
        File.Exists(Path.Combine(mediaConfig.DeletedDirectory, fileName)).ShouldBeTrue("the original file is safe deleted");
        File.Exists(newImportFile).ShouldBeTrue("the re-encoded file is in the import directory");
        (await Ffmpeg.IsMoovAtEnd(newImportFile)).ShouldBe(false, "the new file is fast start");
        var ffprobe = (await factory.Services.GetRequiredService<Ffmpeg>().GetMediaInfo(newImportFile))
            .ShouldNotBeNull("the re-encoded file can be imported");
        ffprobe.response.Streams.ShouldNotBeNull().ShouldContain(it => it.PixFmt == "yuv420p", "the yuv444p test video is re-encoded to yuv420p for iOS");

        using (var response = await importClient.GetFiles())
        {
            var files = response.Content.ShouldNotBeNull();
            files.ShouldNotContain(it => it.Name == fileName, "the original file was moved out of the import directory");
            files.ShouldContain(it => it.Name == newFileName, "the re-encoded file is listed for import");
        }

        // The original is put back: its re-encoded file already exists, so it cannot be re-encoded again
        await Files.Mp4(importFile);
        using (var response = await importClient.Reencode(fileName))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.Conflict, $"{newFileName} already exists");
        }

        // Once that file is gone it can be re-encoded again, and the original is safe deleted under another name
        File.Delete(newImportFile);
        using (var response = await importClient.Reencode(fileName))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, "the re-encode starts again");
        }

        using (var response = await importClient.GetFiles())
        {
            response.Content.ShouldNotBeNull().ShouldContain(it => it.Name == fileName && it.Reencode != null,
                "the file list has the status of the file's re-encode");
        }

        status = await WaitForImportReencode(importClient, fileName, cancellationToken);
        status.State.ShouldBe(ReencodeState.Succeeded, status.Error);
        File.Exists(newImportFile).ShouldBeTrue("the re-encoded file is in the import directory again");
        Directory.GetFiles(mediaConfig.DeletedDirectory, "import reencode-*.mp4")
            .ShouldHaveSingleItem("the second original does not overwrite the first one in the deleted directory");
    }

    [Test(Description = "A re-encode that runs longer than the TTL is stopped and the media is left as is.")]
    public async Task ReencodeExpires()
    {
        // ~5ms: ffmpeg cannot even start in that time
        var (factory, client, mediaClient) = await Start(ttlMinutes: 0.0001);
        await using var _ = factory;
        using var __ = client;
        var mediaConfig = factory.Services.GetRequiredService<MediaConfig>();

        var video = await Import(factory, client, "expire.mp4", Files.Mp4, new()
        {
            Title = "video", OriginalTitle = "", Description = "", Cast = [], Directors = [], Genres = [], Producers = [], Writers = []
        });

        using (var response = await mediaClient.Reencode(video.Id))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, "the re-encode starts");
        }

        // The status may already be forgotten once it expires, so read it straight from the service
        var service = factory.Services.GetRequiredService<ReencodeService>();
        ReencodeStatus? status;
        do
        {
            await Task.Delay(20, factory.CancellationTokenSource.Token);
            status = service.GetStatus(video.Id);
        } while (status?.State == ReencodeState.Running);

        if (status != null)
        {
            status.State.ShouldBe(ReencodeState.Failed, "the re-encode did not finish within the TTL");
            status.Error.ShouldNotBeNull().ShouldContain("did not finish within", customMessage: "the error explains the TTL expired");
        }

        using (var response = await mediaClient.Get(video.Id))
        {
            response.StatusCode.ShouldBe(HttpStatusCode.OK, "the media is left as is when the re-encode fails");
        }
        File.Exists(Path.Combine(mediaConfig.MediaDirectory, $"{video.Md5}.mp4"))
            .ShouldBeTrue("the original file is kept when the re-encode fails");
    }
}
